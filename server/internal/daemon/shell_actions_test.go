package daemon

import (
	"context"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeShellActionClient struct {
	mu           sync.Mutex
	claimed      []ShellActionRun
	cancelledIDs []string
	cancelOnOut  bool
	chunks       []string
	completed    map[string]ShellActionRunCompletion
	done         chan struct{}
}

func newFakeShellActionClient(runs ...ShellActionRun) *fakeShellActionClient {
	return &fakeShellActionClient{
		claimed:   runs,
		completed: make(map[string]ShellActionRunCompletion),
		done:      make(chan struct{}, 10),
	}
}

func (f *fakeShellActionClient) ClaimShellActionRuns(_ context.Context, _ string) ([]ShellActionRun, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.claimed
	f.claimed = nil
	return out, nil
}

func (f *fakeShellActionClient) ListCancelledShellActionRuns(_ context.Context, _ string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := append([]string(nil), f.cancelledIDs...)
	return out, nil
}

func (f *fakeShellActionClient) AppendShellActionRunOutput(_ context.Context, _, _, chunk string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.chunks = append(f.chunks, chunk)
	return f.cancelOnOut, nil
}

func (f *fakeShellActionClient) CompleteShellActionRun(_ context.Context, _, runID string, result ShellActionRunCompletion) error {
	f.mu.Lock()
	f.completed[runID] = result
	f.mu.Unlock()
	f.done <- struct{}{}
	return nil
}

func (f *fakeShellActionClient) output() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.chunks, "")
}

func TestShellActionService_StreamsOutputAndSucceeds(t *testing.T) {
	dir := t.TempDir()
	cmd := "echo hello-shell-action"
	if runtime.GOOS == "windows" {
		cmd = "Write-Output 'hello-shell-action'"
	}
	client := newFakeShellActionClient(ShellActionRun{
		ID:             "run-1",
		ActionName:     "Greet",
		Command:        cmd,
		WorkingDir:     dir,
		TimeoutSeconds: 30,
	})
	svc := newShellActionService(client, nil)
	svc.flushInterval = 20 * time.Millisecond
	svc.claimRuns(t.Context(), "rt-1")

	select {
	case <-client.done:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for shell action completion")
	}

	got := client.completed["run-1"]
	if got.Status != "succeeded" || got.ExitCode == nil || *got.ExitCode != 0 {
		t.Fatalf("unexpected completion: %+v", got)
	}
	if !strings.Contains(client.output(), "hello-shell-action") {
		t.Fatalf("expected streamed output to contain greeting, got %q", client.output())
	}
}

func TestShellActionService_FallbackWorkDir(t *testing.T) {
	fallbackDir := t.TempDir()
	missingDir := fallbackDir + "-does-not-exist"
	cmd := "echo from-fallback"
	if runtime.GOOS == "windows" {
		cmd = "Write-Output 'from-fallback'"
	}
	client := newFakeShellActionClient(ShellActionRun{
		ID:                 "run-2",
		ActionName:         "Fallback",
		Command:            cmd,
		WorkingDir:         missingDir,
		FallbackWorkingDir: fallbackDir,
		TimeoutSeconds:     30,
	})
	svc := newShellActionService(client, nil)
	svc.flushInterval = 20 * time.Millisecond
	svc.claimRuns(t.Context(), "rt-1")

	select {
	case <-client.done:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for fallback shell action")
	}

	if client.completed["run-2"].Status != "succeeded" {
		t.Fatalf("expected succeeded, got %+v", client.completed["run-2"])
	}
	out := client.output()
	if !strings.Contains(out, "no longer exists") || !strings.Contains(out, "from-fallback") {
		t.Fatalf("expected fallback notice + output, got %q", out)
	}
}

func TestShellActionService_CancelsRunningCommand(t *testing.T) {
	dir := t.TempDir()
	cmd := "sleep 30"
	if runtime.GOOS == "windows" {
		cmd = "Start-Sleep -Seconds 30"
	}
	client := newFakeShellActionClient(ShellActionRun{
		ID:             "run-3",
		ActionName:     "Slow",
		Command:        cmd,
		WorkingDir:     dir,
		TimeoutSeconds: 60,
	})
	svc := newShellActionService(client, nil)
	svc.flushInterval = 50 * time.Millisecond
	svc.cancelPollInterval = 100 * time.Millisecond
	svc.claimRuns(t.Context(), "rt-1")

	time.Sleep(300 * time.Millisecond)
	client.mu.Lock()
	client.cancelledIDs = []string{"run-3"}
	client.mu.Unlock()
	svc.pollCancels(t.Context(), "rt-1")

	select {
	case <-client.done:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for cancelled shell action")
	}

	if got := client.completed["run-3"]; got.Status != "cancelled" {
		t.Fatalf("expected cancelled status, got %+v", got)
	}
}
