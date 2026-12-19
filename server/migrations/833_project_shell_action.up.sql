-- Project-level Shell Quick Actions and their daemon execution runs (CELC-98).
CREATE TABLE IF NOT EXISTS project_shell_action (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     UUID NOT NULL,
    project_id       UUID NOT NULL,
    name             TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    command          TEXT NOT NULL,
    working_dir_mode TEXT NOT NULL DEFAULT 'issue_or_project' CHECK (working_dir_mode IN ('issue_or_project', 'project_only')),
    target_daemon_id TEXT NOT NULL DEFAULT '',
    timeout_seconds  INTEGER NOT NULL DEFAULT 600,
    position         INTEGER NOT NULL DEFAULT 0,
    created_by_id    UUID,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_shell_action_run (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id         UUID NOT NULL,
    project_id           UUID NOT NULL,
    action_id            UUID NOT NULL,
    issue_id             UUID,
    runtime_id           UUID NOT NULL,
    daemon_id            TEXT NOT NULL,
    action_name          TEXT NOT NULL,
    command              TEXT NOT NULL,
    working_dir          TEXT NOT NULL,
    fallback_working_dir TEXT NOT NULL DEFAULT '',
    timeout_seconds      INTEGER NOT NULL DEFAULT 600,
    actor_type           TEXT NOT NULL DEFAULT 'member',
    actor_id             UUID,
    status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled', 'expired')),
    cancel_requested     BOOLEAN NOT NULL DEFAULT false,
    exit_code            INTEGER,
    output               TEXT NOT NULL DEFAULT '',
    error                TEXT NOT NULL DEFAULT '',
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at           TIMESTAMPTZ,
    completed_at         TIMESTAMPTZ,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
