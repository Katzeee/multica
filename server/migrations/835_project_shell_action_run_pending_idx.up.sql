CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_project_shell_action_run_pending
    ON project_shell_action_run (runtime_id, created_at)
    WHERE status = 'pending';
