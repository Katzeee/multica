"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CheckCircle2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Terminal,
  Trash2,
  XCircle,
} from "@multica/ui/icons";
import { useWorkspaceId } from "@multica/core/hooks";
import { useModalStore } from "@multica/core/modals";
import {
  projectResourcesOptions,
  projectShellActionRunsOptions,
  projectShellActionsOptions,
  useCreateProjectShellAction,
  useDeleteProjectShellAction,
  useUpdateProjectShellAction,
} from "@multica/core/projects";
import { runtimeListOptions } from "@multica/core/runtimes";
import type {
  LocalDirectoryResourceRef,
  ProjectResource,
  ProjectShellAction,
  ProjectShellActionRun,
  ProjectShellActionWorkingDirMode,
} from "@multica/core/types";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { useLocalDaemonStatus } from "../../platform";
import { buildRuntimeMachines } from "../../runtimes/components/runtime-machines";
import {
  ObjectSection,
  ObjectSectionAction,
  ObjectSectionCard,
  ObjectSectionEmpty,
} from "../../layout/object-page";
import { useT } from "../../i18n";
import { useShellActionRunner } from "./use-shell-action-runner";

const TIMEOUT_OPTIONS = [60, 300, 600, 1800, 3600] as const;
const AUTO_MACHINE_VALUE = "__auto__";

function isLocalDir(
  r: ProjectResource,
): r is ProjectResource & { resource_ref: LocalDirectoryResourceRef } {
  return r.resource_type === "local_directory";
}

function isLiveRun(run: ProjectShellActionRun | undefined): boolean {
  return run?.status === "pending" || run?.status === "running";
}

export function ProjectShellActionsSection({
  projectId,
  readOnly = false,
}: {
  projectId: string;
  readOnly?: boolean;
}) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const { data: actions = [] } = useQuery(projectShellActionsOptions(wsId, projectId));
  const { data: runs = [] } = useQuery({
    ...projectShellActionRunsOptions(wsId, projectId),
    enabled: actions.length > 0,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectShellAction | null>(null);

  const latestRunByAction = useMemo(() => {
    const map = new Map<string, ProjectShellActionRun>();
    for (const run of runs) {
      if (!map.has(run.action_id)) map.set(run.action_id, run);
    }
    return map;
  }, [runs]);

  const { run: runShellAction } = useShellActionRunner(projectId);

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (action: ProjectShellAction) => {
    setEditing(action);
    setDialogOpen(true);
  };

  return (
    <>
      <ObjectSection
        collapsible
        title={t(($) => $.shell_actions.section_header)}
        count={actions.length > 0 ? actions.length : undefined}
        action={
          readOnly ? undefined : (
            <ObjectSectionAction icon={Plus} onClick={openCreate}>
              {t(($) => $.shell_actions.add)}
            </ObjectSectionAction>
          )
        }
      >
        {actions.length === 0 ? (
          <ObjectSectionEmpty
            icon={Terminal}
            description={
              readOnly
                ? t(($) => $.shell_actions.empty_read_only)
                : t(($) => $.shell_actions.empty)
            }
          />
        ) : (
          <ObjectSectionCard>
            {actions.map((action) => (
              <ShellActionRow
                key={action.id}
                projectId={projectId}
                action={action}
                latestRun={latestRunByAction.get(action.id)}
                readOnly={readOnly}
                onRun={() => void runShellAction(action)}
                onEdit={() => openEdit(action)}
              />
            ))}
          </ObjectSectionCard>
        )}
      </ObjectSection>

      {!readOnly && (
        <ProjectShellActionDialog
          projectId={projectId}
          open={dialogOpen}
          action={editing}
          onOpenChange={setDialogOpen}
        />
      )}
    </>
  );
}

function ShellActionRow({
  projectId,
  action,
  latestRun,
  readOnly,
  onRun,
  onEdit,
}: {
  projectId: string;
  action: ProjectShellAction;
  latestRun: ProjectShellActionRun | undefined;
  readOnly: boolean;
  onRun: () => void;
  onEdit: () => void;
}) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const deleteAction = useDeleteProjectShellAction(wsId, projectId);
  const live = isLiveRun(latestRun);

  const openLatestLog = () => {
    if (!latestRun) return;
    useModalStore.getState().open("shell-action-log", {
      projectId,
      runId: latestRun.id,
      issueId: latestRun.issue_id,
    });
  };

  const handleDelete = () => {
    deleteAction.mutateAsync(action.id).then(
      () => toast.success(t(($) => $.shell_actions.toast_deleted)),
      (err: unknown) =>
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.shell_actions.toast_delete_failed),
        ),
    );
  };

  return (
    <div className="group/action flex min-h-11 items-center gap-3 py-1.5 pr-2 pl-3 text-body">
      <Terminal className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="truncate font-medium">{action.name}</span>
        <span className="hidden min-w-0 flex-1 truncate font-mono text-caption text-muted-foreground sm:inline">
          {action.command}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {latestRun && (
          <button
            type="button"
            onClick={openLatestLog}
            className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-caption text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {live ? (
              <Spinner className="size-3" aria-hidden="true" />
            ) : latestRun.status === "succeeded" ? (
              <CheckCircle2 className="size-3 text-success" />
            ) : latestRun.status === "failed" || latestRun.status === "expired" ? (
              <XCircle className="size-3 text-destructive" />
            ) : null}
            <span>{t(($) => $.shell_actions.status[latestRun.status])}</span>
          </button>
        )}
        {!readOnly && (
          <>
            <IconButton
              label={live ? t(($) => $.shell_actions.view_log) : t(($) => $.shell_actions.run)}
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
              onClick={live ? openLatestLog : onRun}
            >
              {live ? <Spinner className="size-3" aria-hidden="true" /> : <Play />}
            </IconButton>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <IconButton
                    label={t(($) => $.shell_actions.row_menu, { name: action.name })}
                    size="icon-xs"
                    className={cn(
                      "text-muted-foreground",
                      "opacity-0 group-hover/action:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 [@media(pointer:coarse)]:opacity-100",
                    )}
                  />
                }
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-36">
                <DropdownMenuItem onClick={onEdit}>
                  <Pencil className="size-3.5" />
                  {t(($) => $.shell_actions.edit)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={deleteAction.isPending}
                  onClick={handleDelete}
                >
                  <Trash2 className="size-3.5" />
                  {t(($) => $.shell_actions.delete)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
    </div>
  );
}

function ProjectShellActionDialog({
  projectId,
  open,
  action,
  onOpenChange,
}: {
  projectId: string;
  open: boolean;
  action: ProjectShellAction | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const daemonStatus = useLocalDaemonStatus();
  const { data: resources = [] } = useQuery({
    ...projectResourcesOptions(wsId, projectId),
    enabled: open,
  });
  const { data: runtimes = [] } = useQuery({
    ...runtimeListOptions(wsId),
    enabled: open,
  });
  const createAction = useCreateProjectShellAction(wsId, projectId);
  const updateAction = useUpdateProjectShellAction(wsId, projectId);

  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [description, setDescription] = useState("");
  const [workingDirMode, setWorkingDirMode] =
    useState<ProjectShellActionWorkingDirMode>("issue_or_project");
  const [targetDaemonId, setTargetDaemonId] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState(600);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (action) {
      setName(action.name);
      setCommand(action.command);
      setDescription(action.description);
      setWorkingDirMode(action.working_dir_mode);
      setTargetDaemonId(action.target_daemon_id);
      setTimeoutSeconds(action.timeout_seconds || 600);
    } else {
      setName("");
      setCommand("");
      setDescription("");
      setWorkingDirMode("issue_or_project");
      setTargetDaemonId("");
      setTimeoutSeconds(600);
    }
  }, [open, action]);

  const machineOptions = useMemo(() => {
    const machines = buildRuntimeMachines(runtimes, {
      now: Date.now(),
      localDaemonId: daemonStatus.daemonId,
      localMachineName: daemonStatus.deviceName,
    });
    return resources.filter(isLocalDir).map((folder) => {
      const m = machines.find((item) => item.daemonId === folder.resource_ref.daemon_id);
      return {
        daemonId: folder.resource_ref.daemon_id,
        label: m?.title ?? folder.resource_ref.local_path,
      };
    });
  }, [resources, runtimes, daemonStatus.daemonId, daemonStatus.deviceName]);

  const canSave = name.trim().length > 0 && command.trim().length > 0 && !saving;

  const handleSubmit = async () => {
    if (!canSave) return;
    setSaving(true);
    const payload = {
      name: name.trim(),
      description: description.trim(),
      command: command.trim(),
      working_dir_mode: workingDirMode,
      target_daemon_id: targetDaemonId,
      timeout_seconds: timeoutSeconds,
    };
    try {
      if (action) {
        await updateAction.mutateAsync({ actionId: action.id, data: payload });
        toast.success(t(($) => $.shell_actions.toast_updated));
      } else {
        await createAction.mutateAsync(payload);
        toast.success(t(($) => $.shell_actions.toast_created));
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : t(($) => $.shell_actions.toast_save_failed),
      );
    } finally {
      setSaving(false);
    }
  };

  const workdirModeItems = useMemo(
    () => [
      {
        value: "issue_or_project" as const,
        label: t(($) => $.shell_actions.workdir_mode_issue_or_project),
      },
      {
        value: "project_only" as const,
        label: t(($) => $.shell_actions.workdir_mode_project_only),
      },
    ],
    [t],
  );

  const timeoutItems = useMemo(
    () =>
      TIMEOUT_OPTIONS.map((sec) => ({
        value: String(sec),
        label:
          sec >= 3600
            ? t(($) => $.shell_actions.timeout_hours, { count: sec / 3600 })
            : t(($) => $.shell_actions.timeout_minutes, { count: Math.round(sec / 60) }),
      })),
    [t],
  );

  const machineSelectItems = useMemo(
    () => [
      { value: AUTO_MACHINE_VALUE, label: t(($) => $.shell_actions.machine_auto) },
      ...machineOptions.map((opt) => ({ value: opt.daemonId, label: opt.label })),
    ],
    [machineOptions, t],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {action
              ? t(($) => $.shell_actions.edit_title)
              : t(($) => $.shell_actions.create_title)}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="shell-action-name">{t(($) => $.shell_actions.field_name)}</Label>
            <Input
              id="shell-action-name"
              value={name}
              maxLength={64}
              placeholder={t(($) => $.shell_actions.field_name_placeholder)}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="shell-action-command">{t(($) => $.shell_actions.field_command)}</Label>
            <Textarea
              id="shell-action-command"
              value={command}
              rows={3}
              maxLength={4000}
              placeholder={t(($) => $.shell_actions.field_command_placeholder)}
              className="font-mono text-caption"
              onChange={(e) => setCommand(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="shell-action-desc">{t(($) => $.shell_actions.field_description)}</Label>
            <Input
              id="shell-action-desc"
              value={description}
              maxLength={200}
              placeholder={t(($) => $.shell_actions.field_description_placeholder)}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t(($) => $.shell_actions.field_workdir_mode)}</Label>
              <Select
                items={workdirModeItems}
                value={workingDirMode}
                onValueChange={(v) => {
                  if (v === "issue_or_project" || v === "project_only") {
                    setWorkingDirMode(v);
                  }
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {workdirModeItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t(($) => $.shell_actions.field_timeout)}</Label>
              <Select
                items={timeoutItems}
                value={String(timeoutSeconds)}
                onValueChange={(v) => setTimeoutSeconds(Number(v) || 600)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {timeoutItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {machineOptions.length > 0 && (
            <div className="space-y-1.5">
              <Label>{t(($) => $.shell_actions.field_machine)}</Label>
              <Select
                items={machineSelectItems}
                value={targetDaemonId || AUTO_MACHINE_VALUE}
                onValueChange={(v) =>
                  setTargetDaemonId(!v || v === AUTO_MACHINE_VALUE ? "" : v)
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {machineSelectItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t(($) => $.shell_actions.cancel)}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canSave}
            aria-busy={saving}
            onClick={() => void handleSubmit()}
          >
            {action ? t(($) => $.shell_actions.save) : t(($) => $.shell_actions.create)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
