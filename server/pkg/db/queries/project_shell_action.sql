-- name: ListProjectShellActions :many
SELECT * FROM project_shell_action
WHERE workspace_id = @workspace_id AND project_id = @project_id
ORDER BY position ASC, created_at ASC, id ASC;

-- name: GetProjectShellAction :one
SELECT * FROM project_shell_action
WHERE id = @id AND workspace_id = @workspace_id AND project_id = @project_id;

-- name: CountProjectShellActions :one
SELECT count(*)::bigint FROM project_shell_action
WHERE workspace_id = @workspace_id AND project_id = @project_id;

-- name: CreateProjectShellAction :one
INSERT INTO project_shell_action (
    workspace_id, project_id, name, description, command,
    working_dir_mode, target_daemon_id, timeout_seconds, position, created_by_id
) VALUES (
    @workspace_id, @project_id, @name, @description, @command,
    @working_dir_mode, @target_daemon_id, @timeout_seconds, @position, @created_by_id
)
RETURNING *;

-- name: UpdateProjectShellAction :one
UPDATE project_shell_action
SET name = @name,
    description = @description,
    command = @command,
    working_dir_mode = @working_dir_mode,
    target_daemon_id = @target_daemon_id,
    timeout_seconds = @timeout_seconds,
    updated_at = now()
WHERE id = @id AND workspace_id = @workspace_id AND project_id = @project_id
RETURNING *;

-- name: DeleteProjectShellAction :exec
DELETE FROM project_shell_action
WHERE id = @id AND workspace_id = @workspace_id AND project_id = @project_id;

-- name: DeleteProjectShellActionsByProject :exec
DELETE FROM project_shell_action
WHERE workspace_id = @workspace_id AND project_id = @project_id;

-- name: DeleteProjectShellActionRunsByProject :exec
DELETE FROM project_shell_action_run
WHERE workspace_id = @workspace_id AND project_id = @project_id;

-- name: CreateProjectShellActionRun :one
INSERT INTO project_shell_action_run (
    workspace_id, project_id, action_id, issue_id, runtime_id, daemon_id,
    action_name, command, working_dir, fallback_working_dir, timeout_seconds,
    actor_type, actor_id
) VALUES (
    @workspace_id, @project_id, @action_id, @issue_id, @runtime_id, @daemon_id,
    @action_name, @command, @working_dir, @fallback_working_dir, @timeout_seconds,
    @actor_type, @actor_id
)
RETURNING *;

-- name: GetProjectShellActionRun :one
SELECT * FROM project_shell_action_run
WHERE id = @id AND workspace_id = @workspace_id AND project_id = @project_id;

-- name: ListProjectShellActionRuns :many
SELECT id, workspace_id, project_id, action_id, issue_id, runtime_id, daemon_id,
       action_name, command, working_dir, fallback_working_dir, timeout_seconds,
       actor_type, actor_id, status, cancel_requested, exit_code, error,
       created_at, started_at, completed_at, updated_at
FROM project_shell_action_run
WHERE workspace_id = @workspace_id
  AND project_id = @project_id
  AND (sqlc.narg('issue_id')::uuid IS NULL OR issue_id = sqlc.narg('issue_id')::uuid)
ORDER BY created_at DESC, id DESC
LIMIT @row_limit;

-- name: CancelPendingProjectShellActionRun :one
UPDATE project_shell_action_run
SET status = 'cancelled',
    cancel_requested = true,
    completed_at = now(),
    updated_at = now()
WHERE id = @id AND workspace_id = @workspace_id AND project_id = @project_id AND status = 'pending'
RETURNING *;

-- name: RequestCancelRunningProjectShellActionRun :one
UPDATE project_shell_action_run
SET cancel_requested = true,
    updated_at = now()
WHERE id = @id AND workspace_id = @workspace_id AND project_id = @project_id AND status = 'running'
RETURNING *;

-- name: ClaimProjectShellActionRuns :many
UPDATE project_shell_action_run
SET status = 'running',
    started_at = now(),
    updated_at = now()
WHERE id IN (
    SELECT r.id FROM project_shell_action_run r
    WHERE r.runtime_id = @runtime_id
      AND r.status = 'pending'
      AND r.cancel_requested = false
      AND r.created_at > @pending_after::timestamptz
    ORDER BY r.created_at ASC
    LIMIT 10
    FOR UPDATE SKIP LOCKED
)
RETURNING *;

-- name: ListCancelledProjectShellActionRuns :many
SELECT id FROM project_shell_action_run
WHERE runtime_id = @runtime_id
  AND status = 'running'
  AND cancel_requested = true;

-- name: AppendProjectShellActionRunOutput :one
UPDATE project_shell_action_run
SET output = right(output || @chunk::text, @max_chars::int),
    updated_at = now()
WHERE id = @id AND runtime_id = @runtime_id AND status = 'running'
RETURNING id, workspace_id, project_id, action_id, issue_id, cancel_requested;

-- name: CompleteProjectShellActionRun :one
UPDATE project_shell_action_run
SET status = @status,
    exit_code = sqlc.narg('exit_code'),
    error = @error,
    completed_at = now(),
    updated_at = now()
WHERE id = @id AND runtime_id = @runtime_id AND status = 'running'
RETURNING *;
