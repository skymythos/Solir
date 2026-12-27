import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { SubagentActivityItem, SubagentStatusName } from "@solir/protocol";
import { StaveScheduler, type AuthoritativeApprovalRecord } from "@solir/stave";
import { DelegatedTasks } from "../components/conversation/DelegatedTasks";
import { cellsFor } from "../components/conversation/TaskMeter";
import { replacesTool, useThreadApproval } from "../components/portal/ThreadApproval";

function ThreadApproval() {
  return useThreadApproval().row;
}

const dispatch = vi.fn();
const graph = { scheduler: new StaveScheduler() };
const state = {
  activeSessionId: "main",
  sessions: [{ id: "thread98", latestRun: { runId: "run98" } }],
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
  useNativeComponentRegistered: () => false,
}));
vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string, vars?: { count?: number }) => key + (vars?.count ?? "") }),
}));
vi.mock("../components/AgentPermissions", () => ({ permissionLabels: { ask: "Ask" } }));
vi.mock("../components/CliBrandIcon", () => ({
  CliBrandIcon: () => null,
  resolveCliDisplayName: () => "Codex",
}));

beforeEach(() => {
  vi.useFakeTimers();
  state.activeSessionId = "main";
  state.activeApprovalModalId = null;
  state.approvalsById = {};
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
  fireEvent.click(screen.getByText("meter.tasks"));
  const rows = screen.getAllByText(/^Role/);
  expect(rows[0]?.textContent).toBe("Role98");
  expect(rows[1]?.textContent).toBe("Role50");
  expect(screen.getByText("meter.queued")).toBeTruthy();
  fireEvent.click(screen.getByText("Role98"));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith({ kind: "session.select", sessionId: "thread98" });
  fireEvent.keyDown(screen.getByText("meter.tasks"), { key: "Escape" });
  expect(screen.queryByText("Role98")).toBeNull();
});
it("keeps an open result list visible through its dismissal deadline", () => {
  const view = render(<DelegatedTasks tasks={[task(1)]} />);
  act(() => vi.advanceTimersByTime(2200));
  fireEvent.click(screen.getByText("meter.tasks"));
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByText("Role1")).toBeTruthy();
  fireEvent.click(screen.getByText("meter.tasks"));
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
