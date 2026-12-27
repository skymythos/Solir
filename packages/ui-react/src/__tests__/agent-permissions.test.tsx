import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationPermission } from "../components/AgentPermissions";

function initial() {
  return {
    activeSessionId: "a",
    activeProjectId: "project",
    selectedCli: "codex",
    composerMode: "write",
    permissionMode: "standard",
    sessions: [
      { id: "a", cli: "codex" },
      { id: "b", cli: "codex" },
    ],
    projects: [{ id: "project", executionEnv: "local" }],
    guardianPolicy: { revision: 7, agentModes: { codex: "auto", agy: "auto", "codex:a": "ask" } },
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
describe("Agent default shortcut", () => {
  it("keeps the conversation restriction and sends a confirmed agent-wide change only once", () => {
    openMenu();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("toolbar-full"));
    fireEvent.click(screen.getByText("newProject.cancel"));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("toolbar-full"));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("perm.confirm"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      kind: "governance.setAgentPermission",
      toolId: "codex",
      sessionId: undefined,
      mode: "full",
      revision: 7,
      confirmFull: true,
    });
  });
  it("resets only this conversation when the restriction is removed", () => {
    openMenu();
    fireEvent.click(screen.getByRole("switch"));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "a", mode: "inherit", confirmFull: false })
    );
  });
  it.each(["session", "revision", "agent"])("discards confirmation after changing %s", (change) => {
    const view = openMenu();
    fireEvent.click(screen.getByTestId("toolbar-full"));
    if (change === "session") state.activeSessionId = "b";
    if (change === "revision") state.guardianPolicy.revision++;
    if (change === "agent") {
      state.selectedCli = "agy";
      state.sessions = [{ id: "a", cli: "agy" }];
    }
    view.rerender(<ConversationPermission />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
  it("respects strict and remote controls", () => {
    state.permissionMode = "strict";
    const view = openMenu();
    fireEvent.click(screen.getByTestId("toolbar-full"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(send).not.toHaveBeenCalled();
    state.projects = [{ id: "project", executionEnv: "remote" }];
    view.rerender(<ConversationPermission />);
    expect(screen.queryByTestId("session-policy")).toBeNull();
  });
});
