"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowDownToLine,
  MessageSquare,
  RotateCw,
  Search,
  Square,
  Terminal,
  WrapText,
} from "@multica/ui/icons";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateComment } from "@multica/core/issues/mutations";
import { useModalStore } from "@multica/core/modals";
import {
  projectShellActionRunOptions,
  useCancelProjectShellActionRun,
  useRunProjectShellAction,
} from "@multica/core/projects";
import type { ProjectShellActionRun, ProjectShellActionRunStatus } from "@multica/core/types";
import { CopyCheckIcon } from "@multica/ui/components/common/copy-check-icon";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { Toggle } from "@multica/ui/components/ui/toggle";
import { copyText } from "@multica/ui/lib/clipboard";
import { cn } from "@multica/ui/lib/utils";
import { useLocalDaemonStatus } from "../../platform";
import { useT } from "../../i18n";

const LIVE_POLL_MS = 2_000;
const COMMENT_OUTPUT_MAX_CHARS = 8_000;

function isLiveStatus(status: ProjectShellActionRunStatus | undefined): boolean {
  return status === "pending" || status === "running";
}

function statusTone(status: ProjectShellActionRunStatus | undefined): string {
  switch (status) {
    case "succeeded":
      return "text-success";
    case "failed":
    case "expired":
      return "text-destructive";
    case "running":
    case "pending":
      return "text-warning";
    default:
      return "text-muted-foreground";
  }
}

function formatDuration(run: ProjectShellActionRun, nowMs: number): string | null {
  const startRaw = run.started_at ?? run.created_at;
  if (!startRaw) return null;
  const startMs = Date.parse(startRaw);
  if (Number.isNaN(startMs)) return null;
  const endMs = run.completed_at ? Date.parse(run.completed_at) : nowMs;
  if (Number.isNaN(endMs)) return null;
  const seconds = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function buildShellRunCommentMarkdown(run: ProjectShellActionRun): string {
  const statusPart =
    run.exit_code !== null
      ? `${run.status} (exit ${run.exit_code})`
      : run.status;
  const lines: string[] = [
    `**${run.action_name}** — \`${statusPart}\``,
    "",
    "```sh",
    run.command,
    "```",
  ];
  const rawOutput = (run.output ?? "").trimEnd();
  if (rawOutput) {
    const truncated = rawOutput.length > COMMENT_OUTPUT_MAX_CHARS;
    const excerpt = truncated
      ? `…(truncated)\n${rawOutput.slice(rawOutput.length - COMMENT_OUTPUT_MAX_CHARS)}`
      : rawOutput;
    lines.push("", "```text", excerpt, "```");
  } else if (run.error) {
    lines.push("", `> ${run.error}`);
  }
  return lines.join("\n");
}

export function ShellActionLogDialog({
  open,
  onClose,
  onOpenChangeComplete,
  data,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChangeComplete?: (open: boolean) => void;
  data: Record<string, unknown> | null;
}) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const { daemonId: localDaemonId } = useLocalDaemonStatus();
  const projectId = typeof data?.projectId === "string" ? data.projectId : "";
  const runId = typeof data?.runId === "string" ? data.runId : "";
  const issueIdFromModal = typeof data?.issueId === "string" ? data.issueId : null;

  const [filter, setFilter] = useState("");
  const [wrap, setWrap] = useState(true);
  const [follow, setFollow] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const bodyRef = useRef<HTMLDivElement>(null);

  const { data: run, isLoading } = useQuery({
    ...projectShellActionRunOptions(wsId, projectId, runId),
    enabled: Boolean(open && wsId && projectId && runId),
    refetchInterval: (query) =>
      isLiveStatus(query.state.data?.status) ? LIVE_POLL_MS : false,
  });

  const live = isLiveStatus(run?.status);
  const effectiveIssueId = issueIdFromModal ?? run?.issue_id ?? null;

  useEffect(() => {
    if (!open || !live) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [open, live]);

  const cancelRun = useCancelProjectShellActionRun(wsId, projectId);
  const rerunAction = useRunProjectShellAction(wsId, projectId);
  const createComment = useCreateComment(effectiveIssueId ?? "");

  const output = run?.output ?? "";
  const allLines = useMemo(() => (output ? output.split(/\r?\n/) : []), [output]);
  const needle = filter.trim().toLowerCase();
  const visibleLines = useMemo(
    () => (needle ? allLines.filter((line) => line.toLowerCase().includes(needle)) : allLines),
    [allLines, needle],
  );

  useLayoutEffect(() => {
    if (!follow || needle) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output, follow, needle]);

  const statusLabel = run
    ? t(($) => $.shell_actions.status[run.status])
    : t(($) => $.shell_actions.status.pending);

  const duration = run ? formatDuration(run, nowMs) : null;

  const handleStop = () => {
    if (!run || cancelRun.isPending || run.cancel_requested) return;
    cancelRun.mutateAsync(run.id).catch((err: unknown) => {
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : t(($) => $.shell_actions.toast_cancel_failed),
      );
    });
  };

  const handleRerun = () => {
    if (!run || rerunAction.isPending) return;
    rerunAction
      .mutateAsync({
        actionId: run.action_id,
        data: {
          ...(effectiveIssueId ? { issue_id: effectiveIssueId } : {}),
          ...(localDaemonId ? { target_daemon_id: localDaemonId } : {}),
        },
      })
      .then(
        (next) => {
          useModalStore.getState().open("shell-action-log", {
            projectId,
            runId: next.id,
            issueId: effectiveIssueId,
          });
        },
        (err: unknown) => {
          toast.error(
            err instanceof Error && err.message
              ? err.message
              : t(($) => $.shell_actions.toast_run_failed),
          );
        },
      );
  };

  const handlePostToComment = () => {
    if (!run || !effectiveIssueId || createComment.isPending) return;
    createComment
      .mutateAsync({ content: buildShellRunCommentMarkdown(run) })
      .then(
        () => toast.success(t(($) => $.shell_actions.log.toast_posted_comment)),
        (err: unknown) =>
          toast.error(
            err instanceof Error && err.message
              ? err.message
              : t(($) => $.shell_actions.log.toast_post_comment_failed),
          ),
      );
  };

  const handleCopy = async () => {
    if (!output) return;
    if (await copyText(output)) {
      toast.success(t(($) => $.shell_actions.log.toast_copied));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent className="flex h-[min(78vh,680px)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <div className="flex items-start gap-2.5 border-b px-4 py-3 pr-10">
          <Terminal className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle className="truncate text-body font-medium">
                {run?.action_name || t(($) => $.shell_actions.section_header)}
              </DialogTitle>
              <span className={cn("inline-flex items-center gap-1 text-caption font-medium", statusTone(run?.status))}>
                {live && <Spinner className="size-3" aria-hidden="true" />}
                {statusLabel}
                {run?.exit_code !== null && run?.exit_code !== undefined && (
                  <span className="tabular-nums">({run.exit_code})</span>
                )}
              </span>
              {duration && (
                <span className="text-caption tabular-nums text-muted-foreground">
                  {duration}
                </span>
              )}
            </div>
            <DialogDescription className="mt-0.5 truncate font-mono text-micro text-muted-foreground">
              {run ? `${run.command} · ${run.working_dir}` : ""}
            </DialogDescription>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/20 px-3 py-2">
          <div className="relative min-w-36 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t(($) => $.shell_actions.log.filter_placeholder)}
              className="h-7 pl-7 text-caption"
            />
          </div>
          <Toggle
            size="sm"
            pressed={wrap}
            onPressedChange={setWrap}
            aria-label={t(($) => $.shell_actions.log.wrap)}
            className="h-7 px-2"
          >
            <WrapText className="size-3.5" />
          </Toggle>
          <Toggle
            size="sm"
            pressed={follow}
            onPressedChange={setFollow}
            aria-label={t(($) => $.shell_actions.log.follow)}
            className="h-7 px-2"
          >
            <ArrowDownToLine className="size-3.5" />
          </Toggle>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!output}
            onClick={() => void handleCopy()}
          >
            <CopyCheckIcon copied={false} className="size-3.5" />
            {t(($) => $.shell_actions.log.copy)}
          </Button>
          {effectiveIssueId && run && !live && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={createComment.isPending}
              aria-busy={createComment.isPending}
              onClick={handlePostToComment}
            >
              <MessageSquare className="size-3.5" />
              {t(($) => $.shell_actions.log.post_to_comment)}
            </Button>
          )}
          {live ? (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              disabled={cancelRun.isPending || Boolean(run?.cancel_requested)}
              onClick={handleStop}
            >
              <Square className="size-3" />
              {run?.cancel_requested
                ? t(($) => $.shell_actions.log.stopping)
                : t(($) => $.shell_actions.log.stop)}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!run || rerunAction.isPending}
              onClick={handleRerun}
            >
              <RotateCw className="size-3.5" />
              {t(($) => $.shell_actions.log.rerun)}
            </Button>
          )}
        </div>

        <div
          ref={bodyRef}
          className="min-h-0 flex-1 overflow-auto bg-background px-4 py-3 font-mono text-caption leading-5"
        >
          {isLoading && !run ? (
            <div className="flex items-center gap-2 text-muted-foreground">
              <Spinner className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.shell_actions.log.loading)}</span>
            </div>
          ) : visibleLines.length > 0 ? (
            <pre
              className={cn(
                "m-0 font-mono text-caption leading-5 text-foreground",
                wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
              )}
            >
              {visibleLines.join("\n")}
            </pre>
          ) : run?.error ? (
            <p className="text-destructive">{run.error}</p>
          ) : live ? (
            <p className="text-muted-foreground">
              {run?.status === "pending"
                ? t(($) => $.shell_actions.log.waiting_daemon)
                : t(($) => $.shell_actions.log.running_no_output)}
            </p>
          ) : (
            <p className="text-muted-foreground">{t(($) => $.shell_actions.log.empty_output)}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
