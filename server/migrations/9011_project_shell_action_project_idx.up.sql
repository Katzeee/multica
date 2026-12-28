CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_project_shell_action_project
    ON project_shell_action (project_id, position, created_at);
