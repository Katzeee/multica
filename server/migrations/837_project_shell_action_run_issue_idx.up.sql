CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_project_shell_action_run_issue
    ON project_shell_action_run (issue_id, created_at DESC)
    WHERE issue_id IS NOT NULL;
