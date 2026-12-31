import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationPermission } from "../components/AgentPermissions";

function initial() {
  return {
    activeSessionId: "a",
    activeProjectId: "project",
    composerTargetEnv: "local",
    selectedCli: "codex",
    composerMode: "write",
    permissionMode: "standard",
    capabilities: { supportsLocalPty: true },
    isStreaming: false,
    subagentsBySession: {},
    coordinationRequest: { projectId: "project", status: "ready" },
    coordinationSettings: { projectId: "project", inheritedManual: false },
    sessions: [
      { id: "a", cli: "codex", projectId: "project", parentSessionId: "" },
      { id: "b", cli: "codex" },
    ],
    projects: [{ id: "project", dir: "/test", executionEnv: "local", mainSessionId: "" }],
    guardianPolicy: {
      revision: 7,
      agentModes: { claude: "auto", codex: "auto", agy: "auto", "codex:a": "ask" },
    },
  };
}
let state = initial();
const send = vi.fn();
vi.mock("../primitives/StaveContext", () => ({
  useSlice: (selector: (s: ReturnType<typeof initial>) => unknown) => selector(state),
  useDispatch: () => send,
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

beforeEach(() => {
  state = initial();
  send.mockReset();
});
afterEach(cleanup);
function openMenu() {
  const view = render(<ConversationPermission />);
  fireEvent.click(screen.getByTestId("session-policy"));
  return view;
}
describe("Conversation permissions", () => {
  it("exposes a scoped group and returns keyboard focus on Escape", () => {
    render(<ConversationPermission />);
    const trigger = screen.getByRole("button", { name: "perm.title · perm.ask" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.hasAttribute("aria-haspopup")).toBe(false);
    trigger.focus();
    fireEvent.click(trigger, { detail: 0 });
    const group = screen.getByRole("group", { name: "perm.title" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(group.id);
    expect(document.activeElement).toBe(screen.getByTestId("toolbar-ask"));
    fireEvent.click(screen.getByTestId("toolbar-full"));
    const cancel = screen.getByText("newProject.cancel");
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(screen.queryByRole("group")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("toolbar-ask"));
    fireEvent.click(trigger);
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(send).not.toHaveBeenCalled();
  });
  it("dismisses without saving on an outside click", () => {
    vi.useFakeTimers();
    try {
      openMenu();
      fireEvent.click(screen.getByTestId("toolbar-full"));
      act(() => {
        vi.runOnlyPendingTimers();
      });
      fireEvent.pointerDown(document.body, { button: 0 });
      fireEvent.pointerUp(document.body, { button: 0 });
      fireEvent.click(document.body);
      expect(screen.queryByRole("group")).toBeNull();
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("drops an unconfirmed choice when moving focus outside the disclosure", () => {
    render(
      <>
        <ConversationPermission />
        <input aria-label="Draft" />
      </>
    );
    fireEvent.click(screen.getByTestId("session-policy"));
    fireEvent.click(screen.getByTestId("toolbar-full"));
    const draft = screen.getByRole("textbox");
    act(() => draft.focus());
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(draft);
    expect(send).not.toHaveBeenCalled();
  });
  it("replaces a conversation restriction only after explicit confirmation", () => {
    openMenu();
    expect(screen.getByTestId("toolbar-ask").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("toolbar-full"));
    fireEvent.click(screen.getByText("newProject.cancel"));
    expect(send).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByTestId("toolbar-full"));
    expect(screen.getByTestId("toolbar-ask").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("toolbar-full"));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("perm.confirm"));
    expect(document.activeElement).toBe(screen.getByTestId("session-policy"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      kind: "governance.setAgentPermission",
      toolId: "codex",
      sessionId: "a",
      mode: "full",
      revision: 7,
      confirmFull: true,
    });
  });
  it.each(["codex", "claude", "agy"])("keeps the %s project draft unbound until send", (cli) => {
    state.selectedCli = cli;
    state.activeSessionId = "";
    state.composerMode = "read";
    const view = openMenu();
    expect(screen.getByTestId("session-policy").getAttribute("aria-label")).toBe(
      "perm.title · perm.plan"
    );
    expect(screen.getByTestId("toolbar-read").getAttribute("aria-pressed")).toBe("true");
    for (const mode of ["ask", "auto", "full"]) {
      expect(screen.queryByTestId("toolbar-" + mode)).toBeNull();
    }
    fireEvent.click(screen.getByTestId("toolbar-write"));
    expect(send.mock.calls).toEqual([[{ kind: "composer.setMode", mode: "write" }]]);
    state.composerMode = "write";
    view.rerender(<ConversationPermission />);
    expect(screen.getByTestId("session-policy").textContent).toBe("thread.write");
    fireEvent.click(screen.getByTestId("session-policy"));
    state.activeSessionId = "a";
    state.sessions[0]!.cli = cli;
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("toolbar-write")).toBeNull();
    expect(screen.getByTestId("session-policy").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByTestId("session-policy"));
    expect(screen.getByTestId("toolbar-full")).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("does not bind a draft over an unresolved, remote or strict session", () => {
    state.activeSessionId = "missing";
    const view = render(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    state.activeSessionId = "";
    state.composerTargetEnv = "remote";
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    state.composerTargetEnv = "local";
    state.permissionMode = "strict";
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
  it.each(["codex", "claude", "agy"])("binds Auto to the %s session", (toolId) => {
    state.selectedCli = toolId;
    state.sessions[0]!.cli = toolId;
    state.composerMode = "read";
    openMenu();
    expect(screen.getByTestId("session-policy").textContent).toBe("perm.plan");
    fireEvent.click(screen.getByTestId("toolbar-auto"));
    expect(send).toHaveBeenCalledWith({
      kind: "governance.setAgentPermission",
      sessionId: "a",
      toolId,
      mode: "auto",
      revision: 7,
      confirmFull: false,
    });
  });
  it.each(["read", "discuss"])("keeps %s outside write grants", (mode) => {
    openMenu();
    fireEvent.click(screen.getByTestId("toolbar-" + mode));
    expect(send).toHaveBeenCalledWith({ kind: "composer.setMode", mode });
  });
  it("keeps an explicit Ask decision visible on a workspace without task routing controls", () => {
    state.projects[0]!.mainSessionId = "a";
    state.composerMode = "workspace";
    openMenu();
    expect(screen.getByTestId("session-policy").getAttribute("aria-label")).toBe(
      "perm.title · perm.ask"
    );
    expect(screen.getByTestId("toolbar-ask").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("mode-propose")).toBeNull();
    expect(screen.queryByTestId("mode-coordinate")).toBeNull();
    expect(screen.getByText("perm.scope")).toBeTruthy();
    fireEvent.click(screen.getByTestId("toolbar-auto"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      kind: "governance.setAgentPermission",
      sessionId: "a",
      toolId: "codex",
      mode: "auto",
      revision: 7,
      confirmFull: false,
    });
  });
  it.each(["auto", "full"])("shows only Auto and Full Access when %s is active", (mode) => {
    state.projects[0]!.mainSessionId = "a";
    state.composerMode = "workspace";
    state.guardianPolicy.agentModes["codex:a"] = mode;
    openMenu();
    const group = screen.getByRole("group");
    expect(Array.from(group.querySelectorAll("button"), (button) => button.dataset.testid)).toEqual(
      ["toolbar-auto", "toolbar-full"]
    );
    expect(document.activeElement).toBe(screen.getByTestId("toolbar-" + mode));
    expect(screen.getByTestId("toolbar-" + mode).getAttribute("aria-pressed")).toBe("true");
    expect(send).not.toHaveBeenCalled();
  });
  it("discards a linked workspace confirmation when the owner becomes unavailable", () => {
    state.projects[0]!.mainSessionId = "main";
    state.composerMode = "workspace";
    Object.assign(state.sessions[0]!, { workspaceId: "b", worktreeMode: "linked" });
    Object.assign(state.sessions[1]!, {
      projectId: "project",
      workspaceId: "b",
      branch: "docs",
      worktreeMode: "worktree",
      worktreePath: "/tmp/isolated",
    });
    const view = openMenu();
    fireEvent.click(screen.getByTestId("toolbar-full"));
    const stale = screen.getByText("perm.confirm");
    state.sessions.pop();
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    fireEvent.click(stale);
    expect(send).not.toHaveBeenCalled();
  });
  it("hides grants during delegated work, then allows a direct turn", () => {
    state.sessions[0]!.parentSessionId = "main";
    state.isStreaming = true;
    const view = render(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    state.isStreaming = false;
    view.rerender(<ConversationPermission />);
    expect(screen.getByTestId("session-policy")).toBeTruthy();
  });
  it("keeps the current default visible without a project", () => {
    state.activeProjectId = "";
    state.activeSessionId = "b";
    state.composerMode = "discuss";
    openMenu();
    expect(screen.getByTestId("session-policy").textContent).toBe("perm.auto");
    expect(screen.queryByTestId("toolbar-read")).toBeNull();
  });
  it.each(["session", "revision", "agent", "directory"])(
    "discards confirmation after changing %s",
    (change) => {
      const view = openMenu();
      fireEvent.click(screen.getByTestId("toolbar-full"));
      const stale = screen.getByText("perm.confirm");
      if (change === "session") state.activeSessionId = "b";
      if (change === "revision") state.guardianPolicy.revision++;
      if (change === "directory") state.projects[0]!.dir = "/another";
      if (change === "agent") {
        state.selectedCli = "agy";
        state.sessions[0]!.cli = "agy";
      }
      view.rerender(<ConversationPermission />);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByTestId("session-policy").getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(stale);
      expect(send).not.toHaveBeenCalled();
    }
  );
  it("requires a supported runtime and a matching host policy", () => {
    state.selectedCli = "gemini";
    state.sessions[0]!.cli = "gemini";
    Object.assign(state.guardianPolicy.agentModes, { gemini: "full" });
    const view = render(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    state.selectedCli = "claude";
    state.sessions[0]!.cli = "claude";
    Reflect.deleteProperty(state.guardianPolicy.agentModes, "claude");
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
  it("respects strict and remote controls", () => {
    state.permissionMode = "strict";
    const view = render(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
    state.permissionMode = "standard";
    expect(send).not.toHaveBeenCalled();
    state.projects[0]!.executionEnv = "remote";
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
  });
});
