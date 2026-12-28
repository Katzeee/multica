// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../../test/i18n";
import type { ProjectShellAction, ProjectShellActionRun } from "@multica/core/types";

const state = vi.hoisted(() => ({
  actions: [] as ProjectShellAction[],
  runs: [] as ProjectShellActionRun[],
  resources: [] as Array<{
    id: string;
    workspace_id: string;
    project_id: string;
    resource_type: string;
    resource_ref: { daemon_id: string; local_path: string; label?: string };
  }>,
  currentRun: null as ProjectShellActionRun | null,
  createMock: vi.fn(),
  updateMock: vi.fn(),
  deleteMock: vi.fn(),
  runMock: vi.fn(),
  cancelMock: vi.fn(),
  createCommentMock: vi.fn(),
  openModalMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/modals", () => ({
  useModalStore: {
    getState: () => ({ open: state.openModalMock }),
  },
}));
vi.mock("@multica/core/projects", () => ({
  projectResourcesOptions: () => ({
    queryKey: ["project-resources"],
    queryFn: () => Promise.resolve(state.resources),
  }),
  projectShellActionsOptions: () => ({
    queryKey: ["project-shell-actions"],
    queryFn: () => Promise.resolve(state.actions),
  }),
  projectShellActionRunsOptions: () => ({
    queryKey: ["project-shell-action-runs"],
    queryFn: () => Promise.resolve(state.runs),
  }),
  projectShellActionRunOptions: () => ({
    queryKey: ["project-shell-action-run"],
    queryFn: () => Promise.resolve(state.currentRun),
  }),
  useCreateProjectShellAction: () => ({ mutateAsync: state.createMock, isPending: false }),
  useUpdateProjectShellAction: () => ({ mutateAsync: state.updateMock, isPending: false }),
  useDeleteProjectShellAction: () => ({ mutateAsync: state.deleteMock, isPending: false }),
  useRunProjectShellAction: () => ({ mutateAsync: state.runMock, isPending: false }),
  useCancelProjectShellActionRun: () => ({ mutateAsync: state.cancelMock, isPending: false }),
}));
vi.mock("@multica/core/runtimes", () => ({
  runtimeListOptions: () => ({ queryKey: ["runtimes"], queryFn: () => Promise.resolve([]) }),
}));
vi.mock("@multica/core/issues/mutations", () => ({
  useCreateComment: () => ({ mutateAsync: state.createCommentMock, isPending: false }),
}));
vi.mock("../../platform", () => ({
  useLocalDaemonStatus: () => ({ daemonId: "daemon-1", deviceName: "Win", running: true }),
}));
vi.mock("sonner", () => ({
  toast: {
    success: state.toastSuccess,
    error: state.toastError,
  },
}));

import { ProjectShellActionsSection } from "./project-shell-actions-section";
import { buildShellRunCommentMarkdown, ShellActionLogDialog } from "./shell-action-log-dialog";

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const sampleAction: ProjectShellAction = {
  id: "act-1",
  workspace_id: "ws-1",
  project_id: "p1",
  name: "Verify fork",
  description: "Run fork checks",
  command: "pwsh -File scripts/verify-fork.ps1",
  working_dir_mode: "issue_or_project",
  target_daemon_id: "",
  timeout_seconds: 600,
  position: 0,
  created_by_id: "u1",
  created_at: "2026-12-19T00:00:00Z",
  updated_at: "2026-12-19T00:00:00Z",
};

const sampleRun: ProjectShellActionRun = {
  id: "run-1",
  workspace_id: "ws-1",
  project_id: "p1",
  action_id: "act-1",
  issue_id: "issue-1",
  runtime_id: "rt-1",
  daemon_id: "daemon-1",
  action_name: "Verify fork",
  command: "pwsh -File scripts/verify-fork.ps1",
  working_dir: "D:\\codes\\multica",
  timeout_seconds: 600,
  actor_type: "member",
  actor_id: "u1",
  status: "succeeded",
  cancel_requested: false,
  exit_code: 0,
  output: "All checks passed\n",
  error: "",
  created_at: "2026-12-19T00:00:00Z",
  started_at: "2026-12-19T00:00:01Z",
  completed_at: "2026-12-19T00:00:05Z",
  updated_at: "2026-12-19T00:00:05Z",
};

describe("ProjectShellActionsSection & ShellActionLogDialog", () => {
  beforeEach(() => {
    state.actions = [sampleAction];
    state.runs = [];
    state.resources = [];
    state.currentRun = sampleRun;
    state.createMock.mockReset().mockResolvedValue(sampleAction);
    state.updateMock.mockReset().mockResolvedValue(sampleAction);
    state.deleteMock.mockReset().mockResolvedValue(undefined);
    state.runMock.mockReset().mockResolvedValue(sampleRun);
    state.cancelMock.mockReset().mockResolvedValue({ ...sampleRun, status: "cancelled" });
    state.createCommentMock.mockReset().mockResolvedValue({});
    state.openModalMock.mockReset();
    state.toastSuccess.mockReset();
    state.toastError.mockReset();
  });

  it("runs a shell action from the project overview and opens the log modal", async () => {
    renderWithI18n(wrap(<ProjectShellActionsSection projectId="p1" />));

    const runBtn = await screen.findByRole("button", { name: "Run" });
    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(state.runMock).toHaveBeenCalledWith({
        actionId: "act-1",
        data: { target_daemon_id: "daemon-1" },
      });
      expect(state.openModalMock).toHaveBeenCalledWith("shell-action-log", {
        projectId: "p1",
        runId: "run-1",
        issueId: "issue-1",
      });
    });
  });

  it("posts run output to an issue comment only on explicit click", async () => {
    renderWithI18n(
      wrap(
        <ShellActionLogDialog
          open
          onClose={vi.fn()}
          data={{ projectId: "p1", runId: "run-1", issueId: "issue-1" }}
        />,
      ),
    );

    expect(await screen.findByText(/All checks passed/)).toBeInTheDocument();
    expect(state.createCommentMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Post to comment" }));
    await waitFor(() =>
      expect(state.createCommentMock).toHaveBeenCalledWith({
        content: buildShellRunCommentMarkdown(sampleRun),
      }),
    );
  });

  it("creates a shell action using the radio cards and segmented timeout controls", async () => {
    state.resources = [
      {
        id: "res-1",
        workspace_id: "ws-1",
        project_id: "p1",
        resource_type: "local_directory",
        resource_ref: { daemon_id: "daemon-1", local_path: "D:\\codes\\multica", label: "multica" },
      },
    ];
    renderWithI18n(wrap(<ProjectShellActionsSection projectId="p1" />));

    fireEvent.click(await screen.findByRole("button", { name: "Add" }));

    const nameInput = await screen.findByLabelText("Name");
    const cmdInput = screen.getByLabelText("Command");
    const descInput = screen.getByLabelText("Description (optional)");

    fireEvent.change(nameInput, { target: { value: "Build desktop" } });
    fireEvent.change(cmdInput, { target: { value: "pnpm build:desktop" } });
    fireEvent.change(descInput, { target: { value: "Windows build" } });

    const projectRadio = screen.getByRole("radio", { name: /Project folder/i });
    fireEvent.click(projectRadio);
    expect(projectRadio).toHaveAttribute("aria-checked", "true");

    const timeoutBtn = screen.getByRole("button", { name: "30m" });
    fireEvent.click(timeoutBtn);
    expect(timeoutBtn).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(state.createMock).toHaveBeenCalledWith({
        name: "Build desktop",
        description: "Windows build",
        command: "pnpm build:desktop",
        working_dir_mode: "project_only",
        target_daemon_id: "",
        timeout_seconds: 1800,
      });
    });
  });

  it("shows Stop button while running and calls cancel", async () => {
    state.currentRun = { ...sampleRun, status: "running", exit_code: null, completed_at: null };
    renderWithI18n(
      wrap(
        <ShellActionLogDialog
          open
          onClose={vi.fn()}
          data={{ projectId: "p1", runId: "run-1", issueId: "issue-1" }}
        />,
      ),
    );

    const stopBtn = await screen.findByRole("button", { name: "Stop" });
    fireEvent.click(stopBtn);
    await waitFor(() => expect(state.cancelMock).toHaveBeenCalledWith("run-1"));
  });
});
