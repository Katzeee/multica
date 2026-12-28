package handler

import (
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
	ctx := t.Context()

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

func TestCommentForceFreshSession_DelayedDelivery(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := t.Context()
	agentID, _, _ := createRuntimeGuardAgent(t, ctx)
	issueID := dbfx.Issue(t, "delayed fresh session", testutil.Cols{
		"status": "in_progress", "assignee_type": "agent", "assignee_id": agentID,
	})
	commentID := dbfx.Comment(t, issueID, "Start a new session")
	dbfx.Cleanup(t, "DELETE FROM comment_delivery_obligation WHERE comment_id=$1", commentID)
	dbfx.Cleanup(t, testutil.DeleteTasksWhere("issue_id=$1"), issueID)
	params := commentDeliveryAdmissionForTest(t, db.UpsertCommentDeliveryObligationParams{
		WorkspaceID: parseUUID(testWorkspaceID), CommentID: parseUUID(commentID),
		AgentID: parseUUID(agentID), ForceFreshSession: true,
	})
	if _, err := testHandler.Queries.UpsertCommentDeliveryObligation(ctx, params); err != nil {
		t.Fatal(err)
	}
	// Reconciliation rebuilds the trigger without the original HTTP request.
	// Re-admitting the same revision must not erase the recipient's choice.
	params.ForceFreshSession = false
	record, err := testHandler.Queries.UpsertCommentDeliveryObligation(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := testHandler.Queries.TryClaimCommentDeliveryObligation(ctx, db.TryClaimCommentDeliveryObligationParams{
		WorkspaceID: record.WorkspaceID, CommentID: record.CommentID, AgentID: record.AgentID, CommentRevision: record.CommentRevision,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := testHandler.drainCommentDeliveryObligation(ctx, claimed); err != nil {
		t.Fatal(err)
	}
	if got := dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND trigger_comment_id=$3 AND force_fresh_session", issueID, agentID, commentID); got != 1 {
		t.Fatalf("delayed delivery queued %d fresh sessions, want 1", got)
	}
}
