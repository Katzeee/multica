package main

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"testing"
)

func TestProjectShellActionRenumberPreservesHistory(t *testing.T) {
	ctx := t.Context()
	schema := createScratchSchema(t, ctx, openTestPool(t), "shell_action_")
	pool := openTestPoolWithSearchPath(t, schema)
	versions := []string{
		"9010_project_shell_action",
		"9011_project_shell_action_project_idx",
		"9012_project_shell_action_run_pending_idx",
		"9013_project_shell_action_run_project_idx",
		"9014_project_shell_action_run_issue_idx",
	}
	apply := func() {
		t.Helper()
		if err := runMigrations(ctx, pool, runOptions{
			Direction: "up", Files: realMigrationFiles(t, versions, "up"),
			SchemaMigrationsTable: schema + ".schema_migrations",
			AdvisoryLockKey:       int64(rand.Uint64()&0x7fffffffffffffff) | 1,
			Hooks:                 hooksForDirection("up"),
		}); err != nil {
			t.Fatal(err)
		}
	}
	apply()

	// The earlier filenames used 833-837 with the same DDL. Recreate those
	// receipts in this schema so the runner must apply the renumbered files.
	for i, version := range versions {
		_, suffix, _ := strings.Cut(version, "_")
		legacy := fmt.Sprintf("%d_%s", 833+i, suffix)
		tag, err := pool.Exec(ctx, "UPDATE schema_migrations SET version = $1 WHERE version = $2", legacy, version)
		if err != nil || tag.RowsAffected() != 1 {
			t.Fatalf("prepare %s: %v (%v)", legacy, tag, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		WITH action AS (
			INSERT INTO project_shell_action(workspace_id, project_id, name, command)
			VALUES (gen_random_uuid(), gen_random_uuid(), 'Check', 'echo hello') RETURNING *
		)
		INSERT INTO project_shell_action_run (
			workspace_id, project_id, action_id, runtime_id, daemon_id, action_name, command,
			working_dir, status, exit_code, output
		)
		SELECT workspace_id, project_id, id, gen_random_uuid(), 'test', name, command,
		       'project', 'succeeded', 0, 'hello' FROM action`); err != nil {
		t.Fatal(err)
	}
	snapshot := func() string {
		t.Helper()
		var state string
		err := pool.QueryRow(ctx, `
			SELECT jsonb_build_array(to_jsonb(a), to_jsonb(r), a.tableoid, r.tableoid,
				(SELECT array_agg(indexrelid ORDER BY indexrelid) FROM pg_index
				 WHERE indrelid IN (a.tableoid, r.tableoid) AND indisvalid AND indisready))::text
			FROM project_shell_action a JOIN project_shell_action_run r ON r.action_id = a.id`).Scan(&state)
		if err != nil {
			t.Fatal(err)
		}
		return state
	}
	before := snapshot()
	for range 2 {
		apply()
		if snapshot() != before {
			t.Fatal("shell action, history or index identity changed during upgrade")
		}
		var recorded int
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM schema_migrations WHERE version = ANY($1)", versions).Scan(&recorded); err != nil || recorded != len(versions) {
			t.Fatalf("renumbered migrations recorded = %d, want %d: %v", recorded, len(versions), err)
		}
	}
	for _, version := range versions[1:] {
		index := concurrentIndexCleanups[version]
		assertIndexValidity(t, pool, schema, index, true)
	}
}
