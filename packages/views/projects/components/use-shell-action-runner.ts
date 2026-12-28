"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { useWorkspaceId } from "@multica/core/hooks";
import { useModalStore } from "@multica/core/modals";
import { useRunProjectShellAction } from "@multica/core/projects";
import type { ProjectShellAction } from "@multica/core/types";
import { useLocalDaemonStatus } from "../../platform";
import { useT } from "../../i18n";

/**
 * Unmount-safe runner for project shell quick actions. Safe to invoke from
 * menus, command palette items, and sidebars: opens the shared log modal on
 * success and toasts any failure via `mutateAsync`.
 */
export function useShellActionRunner(
  projectId: string | null | undefined,
  issueId?: string | null,
) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const { daemonId: localDaemonId } = useLocalDaemonStatus();
  const runMutation = useRunProjectShellAction(wsId, projectId ?? "");

  const run = useCallback(
    (action: Pick<ProjectShellAction, "id" | "name">): Promise<boolean> => {
      if (!projectId) return Promise.resolve(false);
      return runMutation
        .mutateAsync({
          actionId: action.id,
          data: {
            ...(issueId ? { issue_id: issueId } : {}),
            ...(localDaemonId ? { target_daemon_id: localDaemonId } : {}),
          },
        })
        .then(
          (created) => {
            useModalStore.getState().open("shell-action-log", {
              projectId,
              runId: created.id,
              issueId: issueId ?? created.issue_id ?? null,
            });
            return true;
          },
          (error: unknown) => {
            toast.error(
              error instanceof Error && error.message
                ? error.message
                : t(($) => $.shell_actions.toast_run_failed),
            );
            return false;
          },
        );
    },
    [issueId, localDaemonId, projectId, runMutation, t],
  );

  return { run, isPending: runMutation.isPending };
}
