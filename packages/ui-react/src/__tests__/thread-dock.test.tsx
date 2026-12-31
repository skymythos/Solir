import { PortalApprovalCard } from "../components/portal/PortalApprovalCard";
import { TaskDock } from "../components/conversation/OrchestrationStatusStrip";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { SubagentActivityItem, SubagentStatusName } from "@solir/protocol";
import { StaveScheduler, type AuthoritativeApprovalRecord } from "@solir/stave";
import { DelegatedTasks } from "../components/conversation/DelegatedTasks";
import { cellsFor } from "../components/conversation/TaskMeter";
import { ApprovalDock, replacesTool, useThreadApproval } from "../components/portal/ThreadApproval";

function ThreadApproval() {
  return useThreadApproval().row;
}

const dispatch = vi.fn();
const graph = { scheduler: new StaveScheduler() };
let native = false;
const state = {
  activeSessionId: "main",
  blockDescriptorsBySession: { main: [] as { role: string; createdAt: string }[] },
  sessions: [
    { id: "main", projectId: "shop", cli: "claude", workspaceId: "main", branch: "docs/intro" },
    {
      id: "thread98",
      workspaceId: "main",
      projectId: "shop",
      cli: "codex",
      parentSessionId: "main",
      latestRun: { runId: "run98" },
    },
  ],
  subagentsBySession: { main: [] as SubagentActivityItem[] },
  activeProjectId: "shop",
  projects: [{ id: "shop", mainSessionId: "main" }],
  activeApprovalModalId: null as string | null,
  approvalsById: {} as Record<string, AuthoritativeApprovalRecord>,
};
vi.mock("../primitives/StaveContext", () => ({
  useDispatch: () => dispatch,
  useSlice: (read: (s: typeof state) => unknown) => read(state),
  useStaveGraph: () => graph,
}));
vi.mock("../primitives/NativeComponentRegistry", () => ({
  useNativeComponentRegistered: () => native,
}));
vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string, vars?: { count?: number }) => key + (vars?.count ?? "") }),
}));
vi.mock("../components/CliBrandIcon", () => ({
  CliBrandIcon: () => null,
  resolveCliDisplayName: () => "Codex",
}));

beforeEach(() => {
  vi.useFakeTimers();
  native = false;
  state.projects[0]!.mainSessionId = "main";
  state.sessions[1]!.workspaceId = "main";
  state.blockDescriptorsBySession.main = [];
  state.activeSessionId = "main";
  state.activeApprovalModalId = null;
  state.approvalsById = {};
  state.subagentsBySession.main = [];
  dispatch.mockReset();
});
afterEach(() => {
  cleanup();
  graph.scheduler.disposeAll();
  vi.useRealTimers();
});

function task(i: number, status: SubagentStatusName = "completed"): SubagentActivityItem {
  return {
    id: "task" + i,
    parentSessionId: "main",
    childSessionId: "thread" + i,
    role: "Role" + i,
    toolId: "codex",
    model: "model",
    summary: "",
    status,
    updatedAt: new Date().toISOString(),
    runId: "run" + i,
  };
}
function approval(id: string, sessionId: string, projectId = "shop"): AuthoritativeApprovalRecord {
  return {
    id,
    sessionId,
    projectId,
    taskId: "run98",
    action: id,
    title: id,
    impactScope: "test",
    riskLevel: "high",
    channel: "desktop",
    status: "pending",
    createdAt: new Date().toISOString(),
  };
}
it("keeps fixed positions for 120 tasks and partitions larger sets without losing tasks", () => {
  for (const size of [1, 8, 9, 120, 121, 480, 999]) {
    const list = Array.from({ length: size }, (_, i) => task(i));
    const cells = cellsFor(list);
    expect(cells).toHaveLength(Math.min(size, 120));
    expect(cells.flat()).toEqual(list);
  }
});
it("places decisions and failures first without moving the meter or granting permission", () => {
  const items = Array.from({ length: 120 }, (_, i) => task(i));
  items[50] = task(50, "failed");
  items[98] = task(98, "running");
  items[10] = task(10, "pending");
  state.approvalsById = { cmd: approval("cmd", "thread98") };
  const view = render(<DelegatedTasks tasks={items} />);
  expect(screen.getByText("meter.waiting1")).toBeTruthy();
  expect(screen.getByText("meter.failed1")).toBeTruthy();
  const cells = view.container.querySelectorAll("[title]");
  expect(cells).toHaveLength(120);
  expect(cells[98]?.getAttribute("title")).toContain("Role98");
  fireEvent.click(screen.getByTestId("worker-dock-toggle"));
  const rows = screen.getAllByText(/^Role/);
  expect(rows[0]?.textContent).toBe("Role98");
  expect(rows[1]?.textContent).toBe("Role50");
  expect(screen.getByText("meter.queued")).toBeTruthy();
  fireEvent.click(screen.getByText("Role98"));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith({ kind: "session.select", sessionId: "thread98" });
  fireEvent.keyDown(screen.getByTestId("worker-dock-toggle"), { key: "Escape" });
  expect(screen.queryByText("Role98")).toBeNull();
});
it("keeps an open result list visible through its dismissal deadline", () => {
  const view = render(<DelegatedTasks tasks={[task(1)]} />);
  act(() => vi.advanceTimersByTime(2200));
  fireEvent.click(screen.getByTestId("worker-dock-toggle"));
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByText("Role1")).toBeTruthy();
  fireEvent.click(screen.getByTestId("worker-dock-toggle"));
  expect(view.container.childElementCount).toBe(0);
});
it("cancels stale dismissal when a new task starts", () => {
  const view = render(<DelegatedTasks tasks={[task(1)]} />);
  act(() => vi.advanceTimersByTime(2100));
  view.rerender(<DelegatedTasks tasks={[task(1), task(2, "running")]} />);
  act(() => vi.advanceTimersByTime(2600));
  expect(screen.getByText("meter.running1")).toBeTruthy();
  view.rerender(<DelegatedTasks tasks={[task(1), task(2)]} />);
  act(() => vi.advanceTimersByTime(2401));
  expect(view.container.childElementCount).toBe(0);
});
it("keeps unbound approvals in the project and returns from a settled thread without another action", () => {
  const cmd = approval("pytest", "thread98");
  state.approvalsById = {
    site: approval("first", ""),
    other: approval("other", "", "elsewhere"),
    next: approval("second", ""),
    cmd,
  };
  const view = render(<ThreadApproval />);
  expect(screen.getByText("first")).toBeTruthy();
  expect(screen.getByText("decision.pending2")).toBeTruthy();
  expect(screen.queryByText("pytest")).toBeNull();
  state.activeSessionId = "thread98";
  view.rerender(<ThreadApproval />);
  expect(screen.queryByText("first")).toBeNull();
  expect(screen.getByText("pytest")).toBeTruthy();
  state.activeApprovalModalId = cmd.id;
  view.rerender(<ThreadApproval />);
  expect(view.container.childElementCount).toBe(0);
  state.activeApprovalModalId = null;
  state.approvalsById.cmd = { ...cmd, status: "rejected" };
  view.rerender(<ThreadApproval />);
  expect(view.container.querySelector("[data-solir-approval]")).toBeNull();
  state.approvalsById.cmd = { ...cmd, status: "approved", grantScope: "project" };
  view.rerender(<ThreadApproval />);
  expect(screen.getByText("decision.remembered")).toBeTruthy();
  fireEvent.click(screen.getByText("decision.back"));
  expect(dispatch).toHaveBeenCalledWith({ kind: "session.select", sessionId: "main" });
  state.approvalsById.cmd = { ...cmd, status: "approved", taskId: "earlier" };
  view.rerender(<ThreadApproval />);
  expect(view.container.childElementCount).toBe(0);
});
it("mounts a signed slot only after opening the requesting worker and retires it on return", () => {
  const cmd = approval("docs-check", "thread98");
  state.subagentsBySession.main = [task(98, "waiting_approval")];
  state.approvalsById = { cmd };
  const view = render(<TaskDock />);
  expect(view.container.childElementCount).toBe(0);
  view.rerender(<PortalApprovalCard approval={cmd} />);
  expect(view.container.childElementCount).toBe(0);
  state.activeSessionId = "thread98";
  view.rerender(<ApprovalDock inspector />);
  expect(screen.getByText("Codex")).toBeTruthy();
  expect(screen.getByTestId("solir-portal-approval-card").getAttribute("data-solir-approval")).toBe(
    cmd.id
  );
  for (const stale of [
    { ...cmd, projectId: "other" },
    { ...cmd, taskId: "previous" },
    { ...cmd, sessionId: "sibling" },
    { ...cmd, status: "approved" as const },
  ]) {
    state.approvalsById = { cmd: stale };
    view.rerender(<ApprovalDock inspector />);
    expect(view.container.querySelector("[data-solir-approval]")).toBeNull();
  }
  expect(screen.getByText("decision.approved")).toBeTruthy();
  expect(screen.queryByText("decision.back")).toBeNull();
  state.approvalsById = { cmd };
  state.activeSessionId = "main";
  view.rerender(<TaskDock />);
  expect(view.container.childElementCount).toBe(0);
  expect(dispatch).not.toHaveBeenCalled();
});
it("shows the linked worker once for a non-main workspace and yields exclusively to the native host", () => {
  state.projects[0]!.mainSessionId = "original";
  const worker = task(98, "running");
  const assignment = {
    ...worker,
    id: "assignment",
    runId: "batch",
    proposal: {
      requestRunId: "source",
      childRunId: "run98",
      epoch: 1,
      effort: "",
      targetSessionId: "",
      useWorktree: true,
    },
  };
  state.subagentsBySession.main = [assignment, worker];
  const request = approval("verify", "thread98");
  state.approvalsById = { request };
  const view = render(<TaskDock />);
  expect(view.container.querySelector("[data-solir-approval]")).toBeNull();
  const toggle = screen.getByTestId("worker-dock-toggle");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).toContain("0 / 1");
  fireEvent.click(toggle);
  expect(screen.getByTestId("delegated-task-assignment")).toBeTruthy();
  expect(screen.getAllByText("Role98")).toHaveLength(1);
  expect(screen.getByText("projectTabs.statusWaitingApproval")).toBeTruthy();
  expect(screen.queryByTestId("approval-dock")).toBeNull();
  fireEvent.click(screen.getByText("Role98"));
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    kind: "session.select",
    sessionId: "thread98",
  });
  state.activeSessionId = "thread98";
  native = true;
  view.rerender(<TaskDock />);
  expect(screen.queryByTestId("approval-dock")).toBeNull();
  native = false;
  view.rerender(<TaskDock />);
  expect(screen.getByText("docs/intro")).toBeTruthy();
  expect(screen.getByTestId("solir-portal-approval-card").dataset.solirApproval).toBe("verify");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("retires earlier finished badges without hiding an outstanding worker", () => {
  state.projects[0]!.mainSessionId = "original";
  const taskTime = new Date(2026, 1, 1).toISOString();
  state.blockDescriptorsBySession.main = [
    { role: "user", createdAt: new Date(2026, 1, 2).toISOString() },
  ];
  state.subagentsBySession.main = [{ ...task(98, "failed"), updatedAt: taskTime }];
  const view = render(<TaskDock />);
  expect(screen.queryByTestId("worker-dock-toggle")).toBeNull();
  state.subagentsBySession.main = [{ ...task(98, "running"), updatedAt: taskTime }];
  view.rerender(<TaskDock />);
  expect(screen.getByTestId("worker-dock-toggle")).toBeTruthy();
});
it("rejects a different workspace even with the same project and task ids", () => {
  state.projects[0]!.mainSessionId = "original";
  state.sessions[1]!.workspaceId = "isolated";
  state.subagentsBySession.main = [task(98, "running")];
  state.approvalsById = { cmd: approval("docs-check", "thread98") };
  const view = render(<TaskDock />);
  expect(view.container.childElementCount).toBe(0);
});
it("excludes worker decisions from coordinator counts and never advances to them after settlement", () => {
  const first = approval("current", "main");
  const child = approval("child", "thread98");
  state.subagentsBySession.main = [task(98, "running")];
  state.approvalsById = { child, first };
  const view = render(<TaskDock />);
  expect(screen.getByTestId("solir-portal-approval-card").dataset.solirApproval).toBe("current");
  expect(screen.queryByText(/decision.pending/)).toBeNull();
  expect(screen.queryByTestId("worker-dock-toggle")).toBeNull();
  state.approvalsById.first = { ...first, status: "approved" };
  view.rerender(<TaskDock />);
  expect(screen.queryByTestId("approval-dock")).toBeNull();
  state.activeSessionId = "thread98";
  state.approvalsById.child = { ...child, taskId: "previous" };
  view.rerender(<TaskDock />);
  expect(screen.queryByTestId("approval-dock")).toBeNull();
  expect(dispatch).not.toHaveBeenCalled();
});
it("replaces only the matching active tool, preserving history and concurrent commands", () => {
  const cmd = approval("pytest", "thread98");
  const tool = {
    id: "tool",
    kind: "tool_call",
    role: "assistant",
    command: "pytest",
    streaming: true,
    turnId: "run98",
    isError: false,
    createdAt: "",
  } as const;
  expect(replacesTool(cmd, tool)).toBe(true);
  expect(replacesTool(cmd, { ...tool, command: "ls" })).toBe(false);
  expect(replacesTool(cmd, { ...tool, streaming: false })).toBe(false);
  expect(replacesTool(cmd, { ...tool, turnId: "previous" })).toBe(false);
  expect(replacesTool({ ...cmd, status: "approved" }, tool)).toBe(false);
});
