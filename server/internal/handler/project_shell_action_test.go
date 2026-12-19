package handler

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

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
