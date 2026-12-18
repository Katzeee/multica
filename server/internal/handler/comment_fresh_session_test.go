package handler

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestApplyForceFreshCommentAgentTriggers(t *testing.T) {
	agentA := parseUUID("01960000-0000-7000-8000-000000000001")
	agentB := parseUUID("01960000-0000-7000-8000-000000000002")

	triggers := []commentAgentTrigger{
		{Agent: db.Agent{ID: agentA}, Source: commentTriggerSourceIssueAssignee},
		{Agent: db.Agent{ID: agentB}, Source: commentTriggerSourceMentionAgent},
	}

	updated := applyForceFreshCommentAgentTriggers(triggers, []pgtype.UUID{agentB})
	if updated[0].ForceFreshSession {
		t.Fatal("agentA should not be marked ForceFreshSession")
	}
	if !updated[1].ForceFreshSession {
		t.Fatal("agentB should be marked ForceFreshSession")
	}
}

func TestCommentForceFreshSession_PreviewCreateAndClaimPreservesWorkdir(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	agentID, runtimeID, daemonID := createRuntimeGuardAgent(t, ctx)
	issueID := dbfx.Issue(t, "comment fresh session fixture", testutil.Cols{
		"status":        "in_progress",
		"number":        81991,
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})

	// Before any prior run, preview omits last_session_activity_at.
	previewBefore := previewCommentTriggersForTest(t, issueID, map[string]any{"content": "hello"})
	if len(previewBefore.Agents) != 1 || previewBefore.Agents[0].LastSessionActivityAt != nil {
		t.Fatalf("preview before prior session: %+v", previewBefore.Agents)
	}

	// Seed a completed run with a resumable session and work_dir.
	dbfx.Exec(t, `
		INSERT INTO agent_task_queue (
			agent_id, runtime_id, issue_id,
			status, priority, started_at, completed_at,
			session_id, work_dir
		)
		VALUES ($1, $2, $3, 'completed', 0, now() - interval '2 hours', now() - interval '1 hour', 'comment-fresh-prior-sess', '/tmp/comment-fresh-workdir')
	`, agentID, runtimeID, issueID)

	previewAfter := previewCommentTriggersForTest(t, issueID, map[string]any{"content": "follow up"})
	if len(previewAfter.Agents) != 1 || previewAfter.Agents[0].LastSessionActivityAt == nil || *previewAfter.Agents[0].LastSessionActivityAt == "" {
		t.Fatalf("preview after prior session should report last_session_activity_at: %+v", previewAfter.Agents)
	}

	// Create comment requesting a fresh session for this agent.
	postCommentForTriggerPreviewTest(t, issueID, map[string]any{
		"content":               "start fresh please",
		"force_fresh_agent_ids": []string{agentID},
	})

	// Claiming with DaemonCapabilityCheckoutKeepsWorkV1 drops PriorSessionID but keeps PriorWorkDir.
	claimed := claimTaskForRuntimeGuardWithCapabilities(t, runtimeID, daemonID, protocol.DaemonCapabilityCheckoutKeepsWorkV1)
	if claimed.PriorSessionID != "" {
		t.Fatalf("comment force fresh: expected empty PriorSessionID, got %q", claimed.PriorSessionID)
	}
	if claimed.PriorWorkDir != "/tmp/comment-fresh-workdir" {
		t.Fatalf("comment force fresh: expected PriorWorkDir=/tmp/comment-fresh-workdir, got %q", claimed.PriorWorkDir)
	}
}
