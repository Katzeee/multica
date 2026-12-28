package daemon

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/processtree"
)

const (
	shellActionFlushInterval      = 250 * time.Millisecond
	shellActionFlushThreshold     = 8 * 1024
	shellActionCancelPollInterval = 2 * time.Second
	shellActionWaitDelay          = 5 * time.Second
	shellActionDefaultTimeout     = 10 * time.Minute
	shellActionMinTimeout         = 10 * time.Second
	shellActionMaxTimeout         = time.Hour
	shellActionReportTimeout      = 15 * time.Second
)

var errShellActionCancelled = errors.New("shell action cancelled")

type shellActionController interface {
	ClaimShellActionRuns(ctx context.Context, runtimeID string) ([]ShellActionRun, error)
	ListCancelledShellActionRuns(ctx context.Context, runtimeID string) ([]string, error)
	AppendShellActionRunOutput(ctx context.Context, runtimeID, runID, chunk string) (bool, error)
	CompleteShellActionRun(ctx context.Context, runtimeID, runID string, result ShellActionRunCompletion) error
}

// shellActionService claims project shell quick actions queued for this daemon,
// executes them directly in the target directory without an LLM, streams output
// back to the server, and terminates the entire process tree on cancellation or
// timeout.
type shellActionService struct {
	client             shellActionController
	logger             *slog.Logger
	flushInterval      time.Duration
	cancelPollInterval time.Duration

	mu         sync.Mutex
	claiming   map[string]bool
	claimAgain map[string]bool
	cancels    map[string]context.CancelCauseFunc
}

func newShellActionService(client any, logger *slog.Logger) *shellActionService {
	ctl, _ := client.(shellActionController)
	if ctl == nil {
		return nil
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &shellActionService{
		client:             ctl,
		logger:             logger,
		flushInterval:      shellActionFlushInterval,
		cancelPollInterval: shellActionCancelPollInterval,
		claiming:           make(map[string]bool),
		claimAgain:         make(map[string]bool),
		cancels:            make(map[string]context.CancelCauseFunc),
	}
}

func (s *shellActionService) claimRuns(ctx context.Context, runtimeID string) {
	if s == nil || s.client == nil || runtimeID == "" {
		return
	}
	s.mu.Lock()
	if s.claiming[runtimeID] {
		s.claimAgain[runtimeID] = true
		s.mu.Unlock()
		return
	}
	s.claiming[runtimeID] = true
	s.mu.Unlock()

	for {
		runs, err := s.client.ClaimShellActionRuns(ctx, runtimeID)
		if err != nil && ctx.Err() == nil {
			s.logger.Warn("shell actions: claim runs failed", "runtime_id", runtimeID, "error", err)
		}
		for _, run := range runs {
			go s.execute(ctx, runtimeID, run)
		}
		s.mu.Lock()
		again := s.claimAgain[runtimeID]
		delete(s.claimAgain, runtimeID)
		if !again || ctx.Err() != nil {
			delete(s.claiming, runtimeID)
			s.mu.Unlock()
			return
		}
		s.mu.Unlock()
	}
}

func (s *shellActionService) pollCancels(ctx context.Context, runtimeID string) {
	if s == nil || s.client == nil || runtimeID == "" {
		return
	}
	s.mu.Lock()
	hasActive := len(s.cancels) > 0
	s.mu.Unlock()
	if !hasActive {
		return
	}
	ids, err := s.client.ListCancelledShellActionRuns(ctx, runtimeID)
	if err != nil {
		if ctx.Err() == nil {
			s.logger.Debug("shell actions: cancel poll failed", "runtime_id", runtimeID, "error", err)
		}
		return
	}
	for _, id := range ids {
		s.cancelRun(id)
	}
}

func (s *shellActionService) registerCancel(runID string, cancel context.CancelCauseFunc) {
	s.mu.Lock()
	s.cancels[runID] = cancel
	s.mu.Unlock()
}

func (s *shellActionService) unregisterCancel(runID string) {
	s.mu.Lock()
	delete(s.cancels, runID)
	s.mu.Unlock()
}

func (s *shellActionService) cancelRun(runID string) {
	s.mu.Lock()
	cancel := s.cancels[runID]
	s.mu.Unlock()
	if cancel != nil {
		cancel(errShellActionCancelled)
	}
}

func (s *shellActionService) execute(ctx context.Context, runtimeID string, run ShellActionRun) {
	timeout := shellActionDuration(run.TimeoutSeconds)
	runCtx, cancelRun := context.WithCancelCause(ctx)
	runCtx, cancelTimeout := context.WithTimeoutCause(runCtx, timeout, context.DeadlineExceeded)
	defer cancelTimeout()
	defer cancelRun(nil)

	s.registerCancel(run.ID, cancelRun)
	defer s.unregisterCancel(run.ID)

	workDir, fallbackNotice, err := resolveShellActionWorkDir(run.WorkingDir, run.FallbackWorkingDir)
	if err != nil {
		s.reportCompletion(ctx, runtimeID, run.ID, ShellActionRunCompletion{
			Status: "failed",
			Error:  err.Error(),
		})
		return
	}

	buf := newShellOutputBuffer()
	if fallbackNotice != "" {
		_, _ = buf.Write([]byte(fallbackNotice + "\n"))
	}

	flushOnce := func(reportCtx context.Context) {
		chunk := buf.Drain()
		if chunk == "" {
			return
		}
		cancelReq, appendErr := s.client.AppendShellActionRunOutput(reportCtx, runtimeID, run.ID, chunk)
		if appendErr != nil {
			s.logger.Debug("shell actions: append output failed", "run_id", run.ID, "error", appendErr)
			return
		}
		if cancelReq {
			cancelRun(errShellActionCancelled)
		}
	}

	done := make(chan struct{})
	var flusherWG sync.WaitGroup
	flusherWG.Add(1)
	go func() {
		defer flusherWG.Done()
		flushTicker := time.NewTicker(s.flushInterval)
		defer flushTicker.Stop()
		cancelTicker := time.NewTicker(s.cancelPollInterval)
		defer cancelTicker.Stop()
		for {
			select {
			case <-done:
				return
			case <-buf.Notify():
				reqCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shellActionReportTimeout)
				flushOnce(reqCtx)
				cancel()
			case <-flushTicker.C:
				reqCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shellActionReportTimeout)
				flushOnce(reqCtx)
				cancel()
			case <-cancelTicker.C:
				reqCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shellActionReportTimeout)
				s.pollCancels(reqCtx, runtimeID)
				cancel()
			}
		}
	}()

	cmd := buildShellActionCmd(run.Command, workDir)
	cmd.Stdout = buf
	cmd.Stderr = buf
	cmd.Stdin = nil

	runErr := processtree.Run(runCtx, cmd, shellActionWaitDelay)
	close(done)
	flusherWG.Wait()

	finalCtx, cancelFinal := context.WithTimeout(context.WithoutCancel(ctx), shellActionReportTimeout)
	defer cancelFinal()
	flushOnce(finalCtx)

	completion := classifyShellActionResult(runCtx, runErr, timeout)
	s.reportCompletion(ctx, runtimeID, run.ID, completion)
}

func (s *shellActionService) reportCompletion(ctx context.Context, runtimeID, runID string, result ShellActionRunCompletion) {
	reportCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	if err := s.client.CompleteShellActionRun(reportCtx, runtimeID, runID, result); err != nil {
		s.logger.Warn("shell actions: complete run failed", "run_id", runID, "error", err)
	}
}

func shellActionDuration(seconds int) time.Duration {
	if seconds <= 0 {
		return shellActionDefaultTimeout
	}
	d := time.Duration(seconds) * time.Second
	if d < shellActionMinTimeout {
		return shellActionMinTimeout
	}
	if d > shellActionMaxTimeout {
		return shellActionMaxTimeout
	}
	return d
}

func resolveShellActionWorkDir(primary, fallback string) (dir string, notice string, err error) {
	if isExistingDirectory(primary) {
		return primary, "", nil
	}
	if fallback != "" && isExistingDirectory(fallback) {
		return fallback, fmt.Sprintf("[multica] working directory %s no longer exists; running in %s", filepath.Base(primary), fallback), nil
	}
	if strings.TrimSpace(primary) == "" {
		return "", "", errors.New("working directory is empty")
	}
	return "", "", fmt.Errorf("working directory does not exist: %s", primary)
}

func isExistingDirectory(path string) bool {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" || !filepath.IsAbs(trimmed) {
		return false
	}
	st, err := os.Stat(trimmed)
	return err == nil && st.IsDir()
}

func buildShellActionCmd(command, workDir string) *exec.Cmd {
	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		// Force UTF-8 console output so non-ASCII characters stream cleanly.
		script := "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; " + command
		cmd = exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script)
	} else {
		cmd = exec.Command("sh", "-c", command)
	}
	cmd.Dir = workDir
	return cmd
}

func classifyShellActionResult(runCtx context.Context, runErr error, timeout time.Duration) ShellActionRunCompletion {
	if runErr == nil {
		code := 0
		return ShellActionRunCompletion{Status: "succeeded", ExitCode: &code}
	}
	cause := context.Cause(runCtx)
	if errors.Is(cause, errShellActionCancelled) || errors.Is(runErr, errShellActionCancelled) {
		return ShellActionRunCompletion{Status: "cancelled"}
	}
	if errors.Is(cause, context.DeadlineExceeded) || errors.Is(runErr, context.DeadlineExceeded) {
		return ShellActionRunCompletion{
			Status: "failed",
			Error:  fmt.Sprintf("command timed out after %s", timeout.Round(time.Second)),
		}
	}
	var exitErr *exec.ExitError
	if errors.As(runErr, &exitErr) {
		code := exitErr.ExitCode()
		return ShellActionRunCompletion{
			Status:   "failed",
			ExitCode: &code,
			Error:    fmt.Sprintf("exited with status %d", code),
		}
	}
	return ShellActionRunCompletion{
		Status: "failed",
		Error:  runErr.Error(),
	}
}

type shellOutputBuffer struct {
	mu     sync.Mutex
	buf    bytes.Buffer
	notify chan struct{}
}

func newShellOutputBuffer() *shellOutputBuffer {
	return &shellOutputBuffer{
		notify: make(chan struct{}, 1),
	}
}

func (b *shellOutputBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	n, err := b.buf.Write(p)
	shouldNotify := b.buf.Len() >= shellActionFlushThreshold
	b.mu.Unlock()
	if shouldNotify {
		select {
		case b.notify <- struct{}{}:
		default:
		}
	}
	return n, err
}

func (b *shellOutputBuffer) Notify() <-chan struct{} {
	return b.notify
}

func (b *shellOutputBuffer) Drain() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buf.Len() == 0 {
		return ""
	}
	out := b.buf.String()
	b.buf.Reset()
	return out
}
