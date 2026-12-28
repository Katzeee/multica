package handler

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestProjectShellActionRunRoundTrip(t *testing.T) {
	daemonID := uuid.NewString()
	runtimeID := dbfx.Runtime(t, "shell runtime "+daemonID, testutil.Cols{
		"daemon_id": daemonID, "runtime_mode": "local",
	})
	project := createTestProjectForResources(t, "Shell actions")
	createLocalDirectoryResourceFor(t, project.ID, map[string]any{"daemon_id": daemonID, "local_path": "/project"})
	issueID := dbfx.Issue(t, "Run a command", testutil.Cols{"project_id": project.ID})
	actions := "/api/projects/" + project.ID + "/shell-actions"
	var action ProjectShellActionResponse
	create := newRequest(http.MethodPost, actions, UpsertProjectShellActionRequest{Name: "Check", Command: "echo ok"})
	testutil.Call(t, testHandler.CreateProjectShellAction, withURLParam(create, "id", project.ID)).
		Want(http.StatusCreated).JSON(&action)
	var run ProjectShellActionRunResponse
	start := newRequest(http.MethodPost, actions+"/"+action.ID+"/run", RunProjectShellActionRequest{IssueID: issueID})
	testutil.Call(t, testHandler.RunProjectShellAction, withURLParams(start, "id", project.ID, "actionId", action.ID)).
		Want(http.StatusAccepted).JSON(&run)
	if run.Status != "pending" || run.RuntimeID != runtimeID || run.WorkingDir != "/project" {
		t.Fatalf("unexpected queued run: %+v", run)
	}

	daemonRequest := func(runtime, path string, body any) *http.Request {
		req := newOwnerDaemonRequest(http.MethodPost, "/api/daemon/runtimes/"+runtime+"/shell-actions/"+path, body)
		return withURLParams(req, "runtimeId", runtime, "runId", run.ID)
	}
	claim := func() []DaemonShellActionRun {
		t.Helper()
		var response struct{ Runs []DaemonShellActionRun }
		testutil.Call(t, testHandler.ClaimShellActionRuns, daemonRequest(runtimeID, "claim", nil)).
			Want(http.StatusOK).JSON(&response)
		return response.Runs
	}
	if runs := claim(); len(runs) != 1 || runs[0].ID != run.ID || runs[0].IssueID != issueID || runs[0].Command != action.Command {
		t.Fatalf("unexpected claim: %+v", runs)
	}
	if runs := claim(); len(runs) != 0 {
		t.Fatalf("duplicate claim: %+v", runs)
	}
	appendOutput := func(runtime, text string) *testutil.Response {
		t.Helper()
		return testutil.Call(t, testHandler.AppendShellActionRunOutput,
			daemonRequest(runtime, run.ID+"/output", DaemonShellActionOutputRequest{Chunk: text}))
	}
	other := dbfx.Runtime(t, "other runtime "+daemonID)
	appendOutput(other, "wrong runtime").Want(http.StatusNotFound)
	appendOutput(runtimeID, "first").Want(http.StatusOK)
	appendOutput(runtimeID, " second").Want(http.StatusOK)
	path := "/api/projects/" + project.ID + "/shell-action-runs/" + run.ID
	cancel := withURLParams(newRequest(http.MethodPost, path+"/cancel", nil), "id", project.ID, "runId", run.ID)
	testutil.Call(t, testHandler.CancelProjectShellActionRun, cancel).Want(http.StatusOK)
	var cancels struct {
		IDs []string `json:"run_ids"`
	}
	testutil.Call(t, testHandler.ListCancelledShellActionRuns, daemonRequest(runtimeID, "cancels", nil)).
		Want(http.StatusOK).JSON(&cancels)
	if len(cancels.IDs) != 1 || cancels.IDs[0] != run.ID {
		t.Fatalf("unexpected cancellations: %v", cancels.IDs)
	}
	testutil.Call(t, testHandler.CompleteShellActionRun,
		daemonRequest(runtimeID, run.ID+"/complete", DaemonShellActionCompleteRequest{Status: "cancelled"})).Want(http.StatusOK)
	appendOutput(runtimeID, "late").Want(http.StatusNotFound)
	get := withURLParams(newRequest(http.MethodGet, path, nil), "id", project.ID, "runId", run.ID)
	var history ProjectShellActionRunResponse
	testutil.Call(t, testHandler.GetProjectShellActionRun, get).Want(http.StatusOK).JSON(&history)
	if history.Status != "cancelled" || history.Output == nil || *history.Output != "first second" {
		t.Fatalf("unexpected history: %+v", history)
	}
}

func TestValidateShellActionRequest(t *testing.T) {
	t.Run("defaults working_dir_mode and timeout", func(t *testing.T) {
		name, desc, cmd, mode, target, timeout, err := validateShellActionRequest(&UpsertProjectShellActionRequest{
			Name:    "  Run tests  ",
			Command: "  pnpm test  ",
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if name != "Run tests" || desc != "" || cmd != "pnpm test" || mode != "issue_or_project" || target != "" || timeout != 600 {
			t.Fatalf("unexpected normalized values: %q %q %q %q %q %d", name, desc, cmd, mode, target, timeout)
		}
	})

	t.Run("rejects empty name, empty command, bad mode, out-of-range timeout", func(t *testing.T) {
		badTimeout := int32(5)
		cases := []UpsertProjectShellActionRequest{
			{Name: "   ", Command: "echo ok"},
			{Name: "Test", Command: "   "},
			{Name: "Test", Command: "echo ok", WorkingDirMode: "unknown"},
			{Name: "Test", Command: "echo ok", TimeoutSeconds: &badTimeout},
		}
		for i, c := range cases {
			if _, _, _, _, _, _, err := validateShellActionRequest(&c); err == nil {
				t.Errorf("case %d: expected validation error, got nil", i)
			}
		}
	})
}

func TestEffectiveShellActionRunStatus(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	fresh := pgtype.Timestamptz{Time: now.Add(-15 * time.Second), Valid: true}
	stale := pgtype.Timestamptz{Time: now.Add(-2 * time.Minute), Valid: true}

	if got := effectiveShellActionRunStatus("pending", fresh, now); got != "pending" {
		t.Fatalf("fresh pending = %q, want pending", got)
	}
	if got := effectiveShellActionRunStatus("pending", stale, now); got != "expired" {
		t.Fatalf("stale pending = %q, want expired", got)
	}
	if got := effectiveShellActionRunStatus("running", stale, now); got != "running" {
		t.Fatalf("stale running = %q, want running", got)
	}
}

func TestResolveIssueWorkDirOnDaemon(t *testing.T) {
	rtLocal := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	rtRemote := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	runtimes := []db.AgentRuntime{
		{ID: rtLocal, DaemonID: pgtype.Text{String: "daemon-local", Valid: true}},
		{ID: rtRemote, DaemonID: pgtype.Text{String: "daemon-remote", Valid: true}},
	}
	t1 := time.Date(2026, 12, 19, 9, 0, 0, 0, time.UTC)
	t2 := t1.Add(time.Minute)

	// Ignores remote daemon's newer task and picks local worktree.
	got := resolveIssueWorkDirOnDaemon([]db.AgentTaskQueue{
		{
			RuntimeID: rtLocal,
			Status:    "running",
			WorkDir:   pgtype.Text{String: "D:\\codes\\multica-wt\\issue-1", Valid: true},
			CreatedAt: pgtype.Timestamptz{Time: t1, Valid: true},
		},
		{
			RuntimeID: rtRemote,
			Status:    "running",
			WorkDir:   pgtype.Text{String: "/remote/wt/issue-1", Valid: true},
			CreatedAt: pgtype.Timestamptz{Time: t2, Valid: true},
		},
	}, runtimes, "daemon-local")
	if got != "D:\\codes\\multica-wt\\issue-1" {
		t.Fatalf("got %q, want local worktree", got)
	}

	// Prefers durable_work_dir once a worktree task finished and cleaned up.
	got = resolveIssueWorkDirOnDaemon([]db.AgentTaskQueue{
		{
			RuntimeID:      rtLocal,
			Status:         "completed",
			WorkDir:        pgtype.Text{String: "D:\\codes\\multica-wt\\issue-1", Valid: true},
			DurableWorkDir: pgtype.Text{String: "D:\\codes\\multica", Valid: true},
			CreatedAt:      pgtype.Timestamptz{Time: t2, Valid: true},
		},
	}, runtimes, "daemon-local")
	if got != "D:\\codes\\multica" {
		t.Fatalf("got %q, want durable project dir", got)
	}
}
