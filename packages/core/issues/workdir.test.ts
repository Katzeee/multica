// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AgentTask } from "../types/agent";
import type { ProjectResource } from "../types/project";
import {
  findLocalDirectoryPath,
  resolveLocalIssueDirectoryTarget,
  resolveWorkdirCopyTarget,
} from "./workdir";

const terminalStatuses = ["completed", "failed", "cancelled"] as const;

function task(
  status: AgentTask["status"],
  createdAt: string,
  workDir?: string,
  durableWorkDir?: string,
) {
  return {
    status,
    created_at: createdAt,
    work_dir: workDir,
    relative_work_dir: workDir
      ? `relative/${workDir.split("/").pop()}`
      : undefined,
    durable_work_dir: durableWorkDir,
    relative_durable_work_dir: durableWorkDir ? "project" : undefined,
    branch_name: durableWorkDir ? "agent/j/abc12345" : undefined,
  };
}

describe("resolveWorkdirCopyTarget", () => {
  it.each(terminalStatuses)(
    "uses a daemon-confirmed durable directory for a %s task",
    (status) => {
      expect(
        resolveWorkdirCopyTarget([
          task(
            status,
            "2026-08-18T10:00:00Z",
            "/managed/task/worktree",
            "/Users/dev/project",
          ),
        ]),
      ).toEqual({
        path: "/Users/dev/project",
        relativePath: "project",
        branchName: "agent/j/abc12345",
        source: "durable_project_directory",
      });
    },
  );

  it("keeps a running task on its actual workdir", () => {
    expect(
      resolveWorkdirCopyTarget([
        task(
          "running",
          "2026-08-18T10:00:00Z",
          "/managed/task/worktree",
          "/Users/dev/project",
        ),
      ]),
    ).toMatchObject({
      path: "/managed/task/worktree",
      source: "task_workdir",
    });
  });

  it("treats an in-place task workdir as durable without inventing a handoff", () => {
    expect(
      resolveWorkdirCopyTarget([
        task(
          "completed",
          "2026-08-18T10:00:00Z",
          "/Users/dev/project",
        ),
      ]),
    ).toMatchObject({
      path: "/Users/dev/project",
      source: "task_workdir",
    });
  });

  it.each(terminalStatuses)(
    "keeps a terminal %s task on work_dir when no durable handoff was reported",
    (status) => {
      expect(
        resolveWorkdirCopyTarget([
          task(status, "2026-08-18T10:00:00Z", "/preserved/worktree"),
        ]),
      ).toMatchObject({
        path: "/preserved/worktree",
        source: "task_workdir",
      });
    },
  );

  it("uses the newest task with a usable path", () => {
    expect(
      resolveWorkdirCopyTarget([
        task("completed", "2026-08-18T09:00:00Z", "/older"),
        task(
          "completed",
          "2026-08-18T10:00:00Z",
          "/newer-worktree",
          "/newer-project",
        ),
      ]),
    ).toMatchObject({ path: "/newer-project" });
  });

  it("does not trust a durable path on a live task without work_dir", () => {
    expect(
      resolveWorkdirCopyTarget([
        task("running", "2026-08-18T10:00:00Z", undefined, "/project"),
      ]),
    ).toBeUndefined();
  });

  it("returns undefined when no task has a usable path", () => {
    expect(
      resolveWorkdirCopyTarget([
        task("completed", "2026-08-18T10:00:00Z"),
      ]),
    ).toBeUndefined();
  });
});

function localResource(daemonId: string, localPath: string): ProjectResource {
  return {
    id: `res-${daemonId}`,
    project_id: "p1",
    workspace_id: "ws1",
    resource_type: "local_directory",
    resource_ref: {
      daemon_id: daemonId,
      local_path: localPath,
      label: "repo",
      execution_mode: "worktree",
    },
    label: null,
    position: 0,
    created_by: null,
    created_at: "2026-08-18T00:00:00Z",
  };
}

describe("findLocalDirectoryPath", () => {
  it("returns the matching daemon's local_path and ignores other daemons", () => {
    const resources = [
      localResource("daemon-other", "/other/repo"),
      localResource("daemon-local", "D:\\codes\\multica"),
    ];
    expect(findLocalDirectoryPath(resources, "daemon-local")).toBe("D:\\codes\\multica");
    expect(findLocalDirectoryPath(resources, "daemon-missing")).toBeUndefined();
    expect(findLocalDirectoryPath(resources, null)).toBeUndefined();
  });
});

describe("resolveLocalIssueDirectoryTarget", () => {
  const runtimes = [
    { id: "rt-local", daemon_id: "daemon-local" },
    { id: "rt-remote", daemon_id: "daemon-remote" },
  ];
  const projectResources = [localResource("daemon-local", "D:\\codes\\multica")];

  it("prefers a live local worktree and keeps project directory as fallback", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [
          {
            ...task("running", "2026-08-18T10:00:00Z", "D:\\codes\\multica-wt\\issue-1"),
            runtime_id: "rt-local",
          },
        ],
        runtimes,
        projectResources,
        localDaemonId: "daemon-local",
      }),
    ).toEqual({
      path: "D:\\codes\\multica-wt\\issue-1",
      kind: "task_workdir",
      fallbackProjectPath: "D:\\codes\\multica",
    });
  });

  it("keeps a preserved terminal worktree on task_workdir", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [
          {
            ...task("completed", "2026-08-18T10:00:00Z", "D:\\codes\\multica-wt\\issue-1"),
            runtime_id: "rt-local",
          },
        ],
        runtimes,
        projectResources,
        localDaemonId: "daemon-local",
      }),
    ).toEqual({
      path: "D:\\codes\\multica-wt\\issue-1",
      kind: "task_workdir",
      fallbackProjectPath: "D:\\codes\\multica",
    });
  });

  it("returns project_directory after a finalized worktree reports durable_work_dir", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [
          {
            ...task(
              "completed",
              "2026-08-18T10:00:00Z",
              "D:\\codes\\multica-wt\\issue-1",
              "D:\\codes\\multica",
            ),
            runtime_id: "rt-local",
          },
        ],
        runtimes,
        projectResources,
        localDaemonId: "daemon-local",
      }),
    ).toEqual({
      path: "D:\\codes\\multica",
      kind: "project_directory",
    });
  });

  it("classifies in_place tasks matching the project folder (slash/case-insensitively) as project_directory", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [
          {
            ...task("completed", "2026-08-18T10:00:00Z", "d:/codes/multica/"),
            runtime_id: "rt-local",
          },
        ],
        runtimes,
        projectResources,
        localDaemonId: "daemon-local",
      }),
    ).toEqual({
      path: "d:/codes/multica/",
      kind: "project_directory",
    });
  });

  it("ignores tasks that ran on another machine and falls back to this machine's project directory", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [
          {
            ...task("running", "2026-08-18T10:00:00Z", "/remote/mac/worktree"),
            runtime_id: "rt-remote",
          },
        ],
        runtimes,
        projectResources,
        localDaemonId: "daemon-local",
      }),
    ).toEqual({
      path: "D:\\codes\\multica",
      kind: "project_directory",
    });
  });

  it("falls back to project directory when no tasks have run yet", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [],
        runtimes,
        projectResources,
        localDaemonId: "daemon-local",
      }),
    ).toEqual({
      path: "D:\\codes\\multica",
      kind: "project_directory",
    });
  });

  it("returns undefined without a local daemon ID", () => {
    expect(
      resolveLocalIssueDirectoryTarget({
        tasks: [
          {
            ...task("running", "2026-08-18T10:00:00Z", "D:\\codes\\multica-wt\\issue-1"),
            runtime_id: "rt-local",
          },
        ],
        runtimes,
        projectResources,
        localDaemonId: null,
      }),
    ).toBeUndefined();
  });
});
