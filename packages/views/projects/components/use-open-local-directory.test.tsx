// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../../test/i18n";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import type { AgentRuntime, AgentTask, ProjectResource } from "@multica/core/types";

const state = vi.hoisted(() => ({
  canOpen: true,
  desktopOS: "windows" as "macos" | "windows" | "linux" | "unknown",
  daemonId: "daemon-local" as string | null,
  resources: [] as ProjectResource[],
  runtimes: [] as AgentRuntime[],
  openLocalDirectory: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/projects", () => ({
  projectResourcesOptions: (_wsId: string, projectId: string) => ({
    queryKey: ["project-resources", projectId],
    queryFn: () => Promise.resolve(state.resources),
  }),
}));
vi.mock("@multica/core/runtimes", () => ({
  runtimeListOptions: () => ({
    queryKey: ["runtimes"],
    queryFn: () => Promise.resolve(state.runtimes),
  }),
}));
vi.mock("../../platform", () => ({
  canOpenLocalDirectory: () => state.canOpen,
  getDesktopOS: () => state.desktopOS,
  openLocalDirectory: state.openLocalDirectory,
  useLocalDaemonStatus: () => ({ daemonId: state.daemonId, deviceName: "Win", running: true }),
}));
vi.mock("sonner", () => ({
  toast: {
    error: state.toastError,
    info: state.toastInfo,
  },
}));

import {
  OpenProjectLocalDirectoryMenuItem,
  useOpenIssueLocalDirectory,
} from "./use-open-local-directory";

function localResource(daemonId: string, localPath: string): ProjectResource {
  return {
    id: `res-${daemonId}`,
    project_id: "p1",
    workspace_id: "ws-1",
    resource_type: "local_directory",
    resource_ref: {
      daemon_id: daemonId,
      local_path: localPath,
      label: "multica",
      execution_mode: "worktree",
    },
    label: null,
    position: 0,
    created_by: null,
    created_at: "2026-08-18T00:00:00Z",
  };
}

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

function IssueOpenProbe({
  projectId,
  tasks,
}: {
  projectId: string | null;
  tasks: AgentTask[];
}) {
  const { target, label, open } = useOpenIssueLocalDirectory(
    { id: "issue-1", project_id: projectId },
    { tasks },
  );
  if (!target || !label) return <div data-testid="empty" />;
  return (
    <button type="button" onClick={() => void open()}>
      {label}
    </button>
  );
}

describe("Open local directory helpers", () => {
  beforeEach(() => {
    state.canOpen = true;
    state.desktopOS = "windows";
    state.daemonId = "daemon-local";
    state.resources = [localResource("daemon-local", "D:\\codes\\multica")];
    state.runtimes = [
      { id: "rt-local", daemon_id: "daemon-local" } as AgentRuntime,
      { id: "rt-remote", daemon_id: "daemon-remote" } as AgentRuntime,
    ];
    state.openLocalDirectory.mockReset().mockResolvedValue({ ok: true });
    state.toastError.mockReset();
    state.toastInfo.mockReset();
  });

  it("renders OS-adaptive menu item for project menus and opens the folder", async () => {
    renderWithI18n(
      wrap(
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <OpenProjectLocalDirectoryMenuItem projectId="p1" />
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    );

    const item = await screen.findByRole("menuitem", { name: "Open in Explorer" });
    fireEvent.click(item);
    await waitFor(() =>
      expect(state.openLocalDirectory).toHaveBeenCalledWith("D:\\codes\\multica"),
    );
  });

  it("hides project menu item when desktop open capability is absent", async () => {
    state.canOpen = false;
    renderWithI18n(
      wrap(
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <OpenProjectLocalDirectoryMenuItem projectId="p1" />
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    );

    expect(screen.queryByRole("menuitem", { name: /Open in/i })).not.toBeInTheDocument();
  });

  it("opens an issue's active local worktree and falls back to the project folder if pruned", async () => {
    state.openLocalDirectory
      .mockResolvedValueOnce({ ok: false, reason: "not_found" })
      .mockResolvedValueOnce({ ok: true });

    renderWithI18n(
      wrap(
        <IssueOpenProbe
          projectId="p1"
          tasks={[
            {
              id: "t1",
              runtime_id: "rt-local",
              status: "running",
              created_at: "2026-08-18T10:00:00Z",
              work_dir: "D:\\codes\\multica-wt\\issue-1",
            } as AgentTask,
          ]}
        />,
      ),
    );

    const button = await screen.findByRole("button", {
      name: "Open working directory in Explorer",
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(state.openLocalDirectory).toHaveBeenNthCalledWith(
        1,
        "D:\\codes\\multica-wt\\issue-1",
      );
      expect(state.openLocalDirectory).toHaveBeenNthCalledWith(2, "D:\\codes\\multica");
      expect(state.toastInfo).toHaveBeenCalledWith(
        "Working directory was removed; opened project directory instead",
      );
    });
  });

  it("uses Finder wording on macOS and opens project folder when no local task exists", async () => {
    state.desktopOS = "macos";
    renderWithI18n(wrap(<IssueOpenProbe projectId="p1" tasks={[]} />));

    const button = await screen.findByRole("button", {
      name: "Open project directory in Finder",
    });
    fireEvent.click(button);

    await waitFor(() =>
      expect(state.openLocalDirectory).toHaveBeenCalledWith("D:\\codes\\multica"),
    );
  });
});
