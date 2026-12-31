import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  ClefOp,
  create,
  TurnEventSchema,
  turnStatus,
  type SubagentActivityItem,
  type SessionSummary,
} from "@solir/protocol";
import { StaveScheduler, type IntentDispatcher } from "@solir/stave";
import { VerifiedChangeBar } from "../components/VerifiedChangeBar";
import { DelegatedTasks } from "../components/conversation/DelegatedTasks";

const dispatch = vi.fn();
const call = vi.fn();
const graph = {
  clef: { call },
  getState: () => state,
  dispatcher: { dispatch },
  scheduler: new StaveScheduler(),
};
vi.mock("../components/CliBrandIcon", () => ({
  CliBrandIcon: () => null,
  resolveCliDisplayName: () => "Codex",
}));
vi.mock("../primitives/StaveContext", () => ({
  useDispatch: () => dispatch,
  useStaveGraph: () => graph,
  useSlice: (read: (s: typeof state) => unknown) => read(state),
}));
vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

function session(id: string): SessionSummary {
  return {
    id,
    projectId: "p",
    title: id,
    cli: "codex",
    epoch: 1,
    lastSeq: 1,
    eventCount: 1,
    pendingApproval: false,
    updatedAt: "",
    permissionMode: "standard",
    latestRun: create(TurnEventSchema, {
      runId: id + "-run",
      sessionId: id,
      status: turnStatus.done,
    }),
  };
}

function initial() {
  const root = {
    ...session("root"),
    workspaceId: "root",
    worktreePath: "/isolated",
    worktreeMode: "worktree",
    branch: "docs/receipt",
  };
  const linked = { ...session("linked"), workspaceId: root.id, worktreeMode: "linked" };
  const worker = {
    ...session("worker"),
    workspaceId: root.id,
    worktreeMode: "linked",
    parentSessionId: linked.id,
  };
  return {
    activeSessionId: "main",
    activeProjectId: "p",
    sessions: [session("main"), root, linked, worker],
    approvalsById: {},
    projects: [{ id: "p", dir: "/repo", mainSessionId: "main", isGitRepo: true, branch: "main" }],
    connected: true,
    composerDraft: "",
    composerReferences: [],
    composerAttachments: [],
    composerMountedSkills: [],
    composerMountedMcps: [],
    isStreaming: false,
  };
}

let state = initial();
function changes(turnId: string) {
  return {
    projectId: "p",
    source: "turn",
    turnId,
    files: [{ path: "README.md", added: 3, deleted: 1 }],
  };
}

describe("Workspace change receipt", () => {
  beforeEach(() => {
    state = initial();
    dispatch
      .mockReset()
      .mockImplementation((intent: Parameters<IntentDispatcher["dispatch"]>[0]) => {
        if (intent.kind === "session.select") state.activeSessionId = intent.sessionId;
      });
    call.mockReset().mockImplementation(async () => changes(state.activeSessionId + "-run"));
  });
  afterEach(() => {
    cleanup();
    graph.scheduler.disposeAll();
  });
  it("opens the saved local turn without staging or offering a merge", async () => {
    render(<VerifiedChangeBar />);
    fireEvent.click(await screen.findByText("README.md"));
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        op: ClefOp.PROJECT_DIFF,
        reqInit: { projectId: "p", sessionId: "main", source: "turn", turnId: "main-run" },
      })
    );
    expect(screen.getByText("workspaceReceipt.original")).toBeTruthy();
    expect(screen.getByText("+3")).toBeTruthy();
    expect(screen.getByText("−1")).toBeTruthy();
    expect(screen.queryByText("workspaceReceipt.verify")).toBeNull();
    expect(screen.queryByTestId("verified-change")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "workspaceTab.upsert",
        tab: expect.objectContaining({
          kind: "diff",
          targetId: "README.md",
          turn: { sessionId: "main", id: "main-run" },
        }),
      })
    );
  });
  it("uses the linked conversation for review and prepares verification from main without running it", async () => {
    state.activeSessionId = "linked";
    render(<VerifiedChangeBar />);
    fireEvent.click(await screen.findByText("review.viewTurn"));
    expect(screen.getByText("workspaceReceipt.isolated")).toBeTruthy();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "workspaceTab.upsert",
        tab: expect.objectContaining({ turn: { sessionId: "linked", id: "linked-run" } }),
      })
    );
    await act(async () => {
      fireEvent.click(screen.getByText("/verify docs/receipt"));
    });
    expect(dispatch.mock.calls.slice(1)).toEqual([
      [{ kind: "session.select", sessionId: "main" }],
      [{ kind: "composer.seedDraft", text: "/verify docs/receipt" }],
    ]);
  });
  it("preserves the main draft", async () => {
    state.activeSessionId = "root";
    state.composerDraft = "pending edit";
    render(<VerifiedChangeBar />);
    const button = await screen.findByText("/verify docs/receipt");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(dispatch.mock.calls).toEqual([[{ kind: "session.select", sessionId: "main" }]]);
  });
  it("opens only the assigned child's saved changes without leaving the parent", async () => {
    state.activeSessionId = "linked";
    const task: SubagentActivityItem = {
      id: "delivery",
      parentSessionId: "linked",
      childSessionId: "worker",
      role: "Docs",
      toolId: "codex",
      model: "",
      summary: "",
      status: "completed",
      updatedAt: new Date().toISOString(),
      runId: "worker-run",
      changedFiles: ["README.md"],
    };
    const view = render(<DelegatedTasks tasks={[task]} />);
    fireEvent.click(screen.getByTestId("worker-dock-toggle"));
    fireEvent.click(screen.getByTestId("diff-delivery"));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "workspaceTab.upsert",
        tab: expect.objectContaining({ turn: { sessionId: "worker", id: "worker-run" } }),
      })
    );
    expect(state.activeSessionId).toBe("linked");
    view.rerender(<DelegatedTasks tasks={[{ ...task, runId: "stale" }]} />);
    fireEvent.click(screen.getByTestId("diff-delivery"));
    expect(dispatch).toHaveBeenCalledTimes(1);
    state.activeSessionId = "worker";
    view.rerender(<VerifiedChangeBar />);
    expect(await screen.findByText("workspaceReceipt.isolated")).toBeTruthy();
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        reqInit: { projectId: "p", sessionId: "worker", source: "turn", turnId: "worker-run" },
      })
    );
  });
  it("rejects stale responses after navigation and missing snapshots", async () => {
    const pending = Promise.resolve(changes("main-run"));
    call.mockReturnValueOnce(pending).mockRejectedValueOnce(new Error("SNAPSHOT_UNAVAILABLE"));
    const view = render(<VerifiedChangeBar />);
    state.activeSessionId = "linked";
    view.rerender(<VerifiedChangeBar />);
    await act(async () => {
      await pending;
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("workspace-receipt")).toBeNull();
  });
  it("does not fetch an active turn or a remote workspace", () => {
    state.isStreaming = true;
    const view = render(<VerifiedChangeBar />);
    state.isStreaming = false;
    state.sessions = [{ ...session("main"), sshHostId: "remote" }];
    view.rerender(<VerifiedChangeBar />);
    expect(call).not.toHaveBeenCalled();
  });
});
