import type { AgentRuntime, AgentTask } from "../types/agent";
import type { LocalDirectoryResourceRef, ProjectResource } from "../types/project";

type LocalDirectoryResource = ProjectResource & {
  resource_ref: LocalDirectoryResourceRef;
};

function isLocalDirectoryResource(
  resource: ProjectResource,
): resource is LocalDirectoryResource {
  return resource.resource_type === "local_directory";
}

type WorkdirTask = Pick<
  AgentTask,
  | "branch_name"
  | "created_at"
  | "durable_work_dir"
  | "relative_durable_work_dir"
  | "relative_work_dir"
  | "status"
  | "work_dir"
>;

type LocalWorkdirTask = WorkdirTask & Pick<AgentTask, "runtime_id">;

export interface WorkdirCopyTarget {
  path: string;
  relativePath?: string;
  branchName?: string;
  source: "durable_project_directory" | "task_workdir";
}

export interface LocalIssueDirectoryTarget {
  path: string;
  kind: "task_workdir" | "project_directory";
  /** Project directory to fall back to if a task worktree is gone on disk. */
  fallbackProjectPath?: string;
}

const terminalStatuses = new Set(["completed", "failed", "cancelled"]);

/**
 * Resolves the path copied for a task without inferring ownership from the
 * current machine or mutable project configuration.
 *
 * `durable_work_dir` is a daemon-reported lifecycle fact: it is populated only
 * after a disposable worktree was finalized and its removal confirmed. Until
 * then (and for mixed-version deployments) `work_dir` remains authoritative.
 */
export function resolveWorkdirCopyTarget(
  tasks: readonly WorkdirTask[] | undefined,
): WorkdirCopyTarget | undefined {
  const latestTask = tasks
    ?.filter((task) => {
      if (task.work_dir?.trim()) return true;
      return (
        terminalStatuses.has(task.status) &&
        Boolean(task.durable_work_dir?.trim())
      );
    })
    .reduce<WorkdirTask | undefined>(
      (latest, task) =>
        !latest || task.created_at > latest.created_at ? task : latest,
      undefined,
    );

  if (!latestTask) return undefined;

  const durablePath = latestTask.durable_work_dir?.trim();
  if (terminalStatuses.has(latestTask.status) && durablePath) {
    return {
      path: durablePath,
      relativePath: latestTask.relative_durable_work_dir?.trim() || undefined,
      branchName: latestTask.branch_name?.trim() || undefined,
      source: "durable_project_directory",
    };
  }

  const workDir = latestTask.work_dir?.trim();
  if (!workDir) return undefined;
  return {
    path: workDir,
    relativePath: latestTask.relative_work_dir?.trim() || undefined,
    branchName: latestTask.branch_name?.trim() || undefined,
    source: "task_workdir",
  };
}

/**
 * Returns the local directory path pinned to `localDaemonId` on a project, if any.
 */
export function findLocalDirectoryPath(
  resources: readonly ProjectResource[] | undefined,
  localDaemonId: string | null | undefined,
): string | undefined {
  if (!localDaemonId || !resources) return undefined;
  const match = resources
    .filter(isLocalDirectoryResource)
    .find(
      (resource) =>
        resource.resource_ref.daemon_id === localDaemonId &&
        resource.resource_ref.local_path.trim() !== "",
    );
  return match?.resource_ref.local_path.trim();
}

function normalizeDirectoryPath(path: string): string {
  const slashed = path.trim().replace(/\\/g, "/");
  const isWindowsDrive = /^[a-zA-Z]:\//.test(slashed);
  const trimmed =
    slashed.length > 1 && !(isWindowsDrive && slashed.length === 3)
      ? slashed.replace(/\/+$/, "")
      : slashed;
  return isWindowsDrive ? trimmed.toLowerCase() : trimmed;
}

function sameDirectoryPath(a: string, b: string): boolean {
  return normalizeDirectoryPath(a) === normalizeDirectoryPath(b);
}

/**
 * Resolves the local directory an issue's "Open in Explorer/Finder" action
 * should open on this computer:
 *
 * 1. Prefer the newest task that ran on this machine's daemon: while an
 *    isolated worktree is alive or preserved, opens that issue's own worktree;
 *    once finalized and removed (`durable_work_dir`), opens the project dir.
 * 2. Fall back to the project's `local_directory` for this machine when no
 *    local task has run yet (and keep it as fallback if a worktree was pruned).
 */
export function resolveLocalIssueDirectoryTarget({
  tasks,
  runtimes,
  projectResources,
  localDaemonId,
}: {
  tasks: readonly LocalWorkdirTask[] | undefined;
  runtimes: readonly Pick<AgentRuntime, "id" | "daemon_id">[] | undefined;
  projectResources: readonly ProjectResource[] | undefined;
  localDaemonId: string | null | undefined;
}): LocalIssueDirectoryTarget | undefined {
  if (!localDaemonId) return undefined;

  const projectPath = findLocalDirectoryPath(projectResources, localDaemonId);
  const localRuntimeIds = new Set(
    (runtimes ?? [])
      .filter((runtime) => runtime.daemon_id === localDaemonId)
      .map((runtime) => runtime.id),
  );
  const localTasks =
    localRuntimeIds.size > 0
      ? tasks?.filter((task) => localRuntimeIds.has(task.runtime_id))
      : undefined;
  const taskTarget = resolveWorkdirCopyTarget(localTasks);

  if (taskTarget) {
    const matchesProject = Boolean(
      projectPath && sameDirectoryPath(taskTarget.path, projectPath),
    );
    if (taskTarget.source === "durable_project_directory" || matchesProject) {
      return {
        path: taskTarget.path,
        kind: "project_directory",
        ...(projectPath && !matchesProject
          ? { fallbackProjectPath: projectPath }
          : {}),
      };
    }
    return {
      path: taskTarget.path,
      kind: "task_workdir",
      ...(projectPath ? { fallbackProjectPath: projectPath } : {}),
    };
  }

  if (projectPath) {
    return {
      path: projectPath,
      kind: "project_directory",
    };
  }

  return undefined;
}
