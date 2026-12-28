"use client";

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { FolderOpen } from "@multica/ui/icons";
import { DropdownMenuItem } from "@multica/ui/components/ui/dropdown-menu";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  findLocalDirectoryPath,
  resolveLocalIssueDirectoryTarget,
  type LocalIssueDirectoryTarget,
} from "@multica/core/issues";
import { projectResourcesOptions } from "@multica/core/projects";
import { runtimeListOptions } from "@multica/core/runtimes";
import type { AgentTask, Issue } from "@multica/core/types";
import {
  canOpenLocalDirectory,
  getDesktopOS,
  openLocalDirectory,
  useLocalDaemonStatus,
  type DesktopOS,
  type OpenLocalDirectoryResult,
} from "../../platform";
import { useT } from "../../i18n";

export const OPEN_LOCAL_DIRECTORY_KEYWORDS = [
  "open",
  "explorer",
  "finder",
  "folder",
  "directory",
  "workdir",
  "打开",
  "资源管理器",
  "访达",
  "目录",
  "文件夹",
];

type TranslateFn<N extends "projects" | "issues"> = ReturnType<typeof useT<N>>["t"];

export function openProjectDirectoryLabel(
  os: DesktopOS,
  tProjects: TranslateFn<"projects">,
): string {
  if (os === "windows") return tProjects(($) => $.resources.open_in_explorer);
  if (os === "macos") return tProjects(($) => $.resources.open_in_finder);
  return tProjects(($) => $.resources.open_in_file_manager);
}

export function openIssueDirectoryLabel(
  os: DesktopOS,
  kind: LocalIssueDirectoryTarget["kind"],
  tIssues: TranslateFn<"issues">,
): string {
  if (kind === "task_workdir") {
    if (os === "windows") return tIssues(($) => $.actions.open_workdir_in_explorer);
    if (os === "macos") return tIssues(($) => $.actions.open_workdir_in_finder);
    return tIssues(($) => $.actions.open_workdir_in_file_manager);
  }
  if (os === "windows") return tIssues(($) => $.actions.open_project_directory_in_explorer);
  if (os === "macos") return tIssues(($) => $.actions.open_project_directory_in_finder);
  return tIssues(($) => $.actions.open_project_directory_in_file_manager);
}

interface OpenDirectoryFeedbackMessages {
  notFound: string;
  notADirectory: string;
  failed: string;
  fallbackOpened?: string;
}

function reportOpenFailure(
  result: OpenLocalDirectoryResult,
  messages: OpenDirectoryFeedbackMessages,
): void {
  if (result.reason === "not_found") {
    toast.error(messages.notFound);
    return;
  }
  if (result.reason === "not_a_directory") {
    toast.error(messages.notADirectory);
    return;
  }
  toast.error(result.error || messages.failed);
}

export async function openDirectoryWithFeedback(
  path: string,
  {
    fallbackPath,
    messages,
  }: {
    fallbackPath?: string;
    messages: OpenDirectoryFeedbackMessages;
  },
): Promise<boolean> {
  const result = await openLocalDirectory(path);
  if (result.ok) return true;

  if (result.reason === "not_found" && fallbackPath) {
    const fallbackResult = await openLocalDirectory(fallbackPath);
    if (fallbackResult.ok) {
      if (messages.fallbackOpened) toast.info(messages.fallbackOpened);
      return true;
    }
    reportOpenFailure(fallbackResult, messages);
    return false;
  }

  reportOpenFailure(result, messages);
  return false;
}

export function useOpenProjectLocalDirectory(
  projectId: string | null | undefined,
  options?: { enabled?: boolean },
) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const canOpen = canOpenLocalDirectory();
  const { daemonId: localDaemonId } = useLocalDaemonStatus();
  const enabled = Boolean((options?.enabled ?? true) && canOpen && localDaemonId && projectId);

  const { data: resources } = useQuery({
    ...projectResourcesOptions(wsId, projectId ?? ""),
    enabled,
  });

  const path = useMemo(
    () => (enabled ? findLocalDirectoryPath(resources, localDaemonId) : undefined),
    [enabled, resources, localDaemonId],
  );

  const label = openProjectDirectoryLabel(getDesktopOS(), t);

  const open = useCallback(() => {
    if (!path) return Promise.resolve(false);
    return openDirectoryWithFeedback(path, {
      messages: {
        notFound: t(($) => $.resources.open_directory_not_found),
        notADirectory: t(($) => $.resources.open_directory_not_a_directory),
        failed: t(($) => $.resources.open_directory_failed),
      },
    });
  }, [path, t]);

  return { path, label, open };
}

/**
 * Menu item for project surfaces (sidebar right-click, projects list, project
 * header menu). Base UI mounts menu content lazily on open, so lists incur no
 * extra queries while menus stay closed.
 */
export function OpenProjectLocalDirectoryMenuItem({
  projectId,
}: {
  projectId: string;
}) {
  const { path, label, open } = useOpenProjectLocalDirectory(projectId);
  if (!path) return null;

  return (
    <DropdownMenuItem onClick={() => void open()}>
      <FolderOpen className="size-3.5" />
      {label}
    </DropdownMenuItem>
  );
}

export function useOpenIssueLocalDirectory(
  issue: Pick<Issue, "id" | "project_id"> | null | undefined,
  options?: {
    enabled?: boolean;
    tasks?: readonly AgentTask[];
  },
) {
  const { t: tIssues } = useT("issues");
  const { t: tProjects } = useT("projects");
  const wsId = useWorkspaceId();
  const canOpen = canOpenLocalDirectory();
  const { daemonId: localDaemonId } = useLocalDaemonStatus();
  const enabled = Boolean((options?.enabled ?? true) && canOpen && localDaemonId && issue);

  const { data: runtimes } = useQuery({
    ...runtimeListOptions(wsId),
    enabled,
  });
  const { data: projectResources } = useQuery({
    ...projectResourcesOptions(wsId, issue?.project_id ?? ""),
    enabled: Boolean(enabled && issue?.project_id),
  });

  const target = useMemo(
    () =>
      enabled
        ? resolveLocalIssueDirectoryTarget({
            tasks: options?.tasks,
            runtimes,
            projectResources,
            localDaemonId,
          })
        : undefined,
    [enabled, options?.tasks, runtimes, projectResources, localDaemonId],
  );

  const label = target
    ? openIssueDirectoryLabel(getDesktopOS(), target.kind, tIssues)
    : undefined;

  const open = useCallback(() => {
    if (!target) return Promise.resolve(false);
    return openDirectoryWithFeedback(target.path, {
      fallbackPath: target.fallbackProjectPath,
      messages: {
        notFound: tIssues(($) => $.detail.workdir_open_not_found),
        notADirectory: tProjects(($) => $.resources.open_directory_not_a_directory),
        failed: tIssues(($) => $.detail.workdir_open_failed),
        fallbackOpened: tIssues(($) => $.detail.workdir_open_fallback_project),
      },
    });
  }, [target, tIssues, tProjects]);

  return { target, label, open };
}
