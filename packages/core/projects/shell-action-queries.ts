import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { projectKeys } from "./queries";
import type {
  CreateProjectShellActionRequest,
  ListProjectShellActionRunsResponse,
  ListProjectShellActionsResponse,
  ProjectShellActionRun,
  RunProjectShellActionRequest,
  UpdateProjectShellActionRequest,
} from "../types";

export const projectShellActionKeys = {
  list: (wsId: string, projectId: string) =>
    [...projectKeys.detail(wsId, projectId), "shell-actions"] as const,
  runsPrefix: (wsId: string, projectId: string) =>
    [...projectKeys.detail(wsId, projectId), "shell-action-runs"] as const,
  runs: (wsId: string, projectId: string, issueId?: string | null) =>
    [
      ...projectKeys.detail(wsId, projectId),
      "shell-action-runs",
      issueId ?? "all",
    ] as const,
  run: (wsId: string, projectId: string, runId: string) =>
    [...projectKeys.detail(wsId, projectId), "shell-action-run", runId] as const,
};

export function projectShellActionsOptions(wsId: string, projectId: string) {
  return queryOptions({
    queryKey: projectShellActionKeys.list(wsId, projectId),
    queryFn: () => api.listProjectShellActions(projectId),
    select: (data) => data.actions,
  });
}

export function projectShellActionRunsOptions(
  wsId: string,
  projectId: string,
  issueId?: string | null,
) {
  return queryOptions({
    queryKey: projectShellActionKeys.runs(wsId, projectId, issueId),
    queryFn: () =>
      api.listProjectShellActionRuns(projectId, {
        ...(issueId ? { issueId } : {}),
        limit: 30,
      }),
    select: (data) => data.runs,
  });
}

export function projectShellActionRunOptions(
  wsId: string,
  projectId: string,
  runId: string,
) {
  return queryOptions({
    queryKey: projectShellActionKeys.run(wsId, projectId, runId),
    queryFn: () => api.getProjectShellActionRun(projectId, runId),
  });
}

export function useCreateProjectShellAction(wsId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateProjectShellActionRequest) =>
      api.createProjectShellAction(projectId, data),
    onSuccess: (created) => {
      qc.setQueryData<ListProjectShellActionsResponse>(
        projectShellActionKeys.list(wsId, projectId),
        (old) =>
          old && !old.actions.some((a) => a.id === created.id)
            ? {
                ...old,
                actions: [...old.actions, created],
                total: old.total + 1,
              }
            : old,
      );
    },
    onSettled: () => {
      qc.invalidateQueries({
        queryKey: projectShellActionKeys.list(wsId, projectId),
      });
    },
  });
}

export function useUpdateProjectShellAction(wsId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      actionId,
      data,
    }: {
      actionId: string;
      data: UpdateProjectShellActionRequest;
    }) => api.updateProjectShellAction(projectId, actionId, data),
    onSuccess: (updated) => {
      qc.setQueryData<ListProjectShellActionsResponse>(
        projectShellActionKeys.list(wsId, projectId),
        (old) =>
          old
            ? {
                ...old,
                actions: old.actions.map((a) =>
                  a.id === updated.id ? updated : a,
                ),
              }
            : old,
      );
    },
    onSettled: () => {
      qc.invalidateQueries({
        queryKey: projectShellActionKeys.list(wsId, projectId),
      });
    },
  });
}

export function useDeleteProjectShellAction(wsId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (actionId: string) =>
      api.deleteProjectShellAction(projectId, actionId),
    onSuccess: async (_data, actionId) => {
      await qc.cancelQueries({
        queryKey: projectShellActionKeys.list(wsId, projectId),
      });
      qc.setQueryData<ListProjectShellActionsResponse>(
        projectShellActionKeys.list(wsId, projectId),
        (old) => {
          if (!old) return old;
          const next = old.actions.filter((a) => a.id !== actionId);
          return { ...old, actions: next, total: next.length };
        },
      );
    },
    onSettled: () => {
      qc.invalidateQueries({
        queryKey: projectShellActionKeys.list(wsId, projectId),
      });
    },
  });
}

export function useRunProjectShellAction(wsId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      actionId,
      data,
    }: {
      actionId: string;
      data?: RunProjectShellActionRequest;
    }) => api.runProjectShellAction(projectId, actionId, data),
    onSuccess: (run) => {
      qc.setQueryData<ProjectShellActionRun>(
        projectShellActionKeys.run(wsId, projectId, run.id),
        run,
      );
      qc.setQueriesData<ListProjectShellActionRunsResponse>(
        { queryKey: projectShellActionKeys.runsPrefix(wsId, projectId) },
        (old) =>
          old && !old.runs.some((r) => r.id === run.id)
            ? { ...old, runs: [run, ...old.runs], total: old.total + 1 }
            : old,
      );
    },
    onSettled: () => {
      qc.invalidateQueries({
        queryKey: projectShellActionKeys.runsPrefix(wsId, projectId),
      });
    },
  });
}

export function useCancelProjectShellActionRun(wsId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) =>
      api.cancelProjectShellActionRun(projectId, runId),
    onSuccess: (updated) => {
      qc.setQueryData<ProjectShellActionRun>(
        projectShellActionKeys.run(wsId, projectId, updated.id),
        (old) => (old ? { ...old, ...updated, output: updated.output ?? old.output } : updated),
      );
    },
    onSettled: (_data, _err, runId) => {
      qc.invalidateQueries({
        queryKey: projectShellActionKeys.runsPrefix(wsId, projectId),
      });
      qc.invalidateQueries({
        queryKey: projectShellActionKeys.run(wsId, projectId, runId),
      });
    },
  });
}
