import { describe, it, expect } from "vite-plus/test";
import type { PtySessionSummary } from "@solir/protocol";
import { workbenchTest } from "./controllers/workbenchTest";
import { terminalListPatch, workspaceTerminal, terminalOwner } from "./state/terminal";

const original: PtySessionSummary = {
  sessionId: "a",
  ownerSessionId: "copy",
  projectId: "project",
  profile: "sandboxed",
  cwd: "/work/copy",
  running: true,
  createdAtMs: 1,
  cols: 80,
  rows: 24,
  sandboxAutoAllow: false,
  hasInput: false,
};
const replacement: PtySessionSummary = {
  ...original,
  sessionId: "b",
  replacesSessionId: "a",
  sourceKey: "next",
  cwd: "/work/other",
  hasInput: true,
  createdAtMs: 2,
};

function harness() {
  const { store } = workbenchTest("report.go");
  store.setState({
    workspaceTabs: [{ id: "terminal", kind: "terminal", targetId: "a", title: "Run", order: 0 }],
    activeWorkspaceTabId: "terminal",
    ptySessionsById: { a: original },
  });
  const state = store.getState();
  return { store, state };
}

describe("Terminal source restoration", () => {
  it("keeps the tab in place after a detached window changes a prompt", () => {
    const { store, state } = harness();
    const patch = terminalListPatch(state, state, [replacement]);
    store.setState(patch);
    const current = store.getState();
    expect(current.activeWorkspaceTabId).toBe("terminal");
    expect(current.workspaceTabs).toEqual([
      { id: "terminal", kind: "terminal", targetId: "b", title: "Run", order: 0 },
    ]);
    expect(current.activePtySessionId).toBe("b");
    expect(workspaceTerminal(current, "a")).toBeUndefined();
    expect(workspaceTerminal(current, "b")).toMatchObject({ cwd: "/work/other" });
  });
  it("does not redirect a tab to a different project, owner or an unrelated shell", () => {
    for (const change of [
      { ownerSessionId: "foreign" },
      { projectId: "elsewhere" },
      { replacesSessionId: "" },
      { hasInput: false },
      { running: false },
    ]) {
      const { store, state } = harness();
      store.setState(terminalListPatch(state, state, [{ ...replacement, ...change }]));
      expect(store.getState().activePtySessionId).toBe("a");
    }
  });
  it("only retargets the originating inactive view and never duplicates an existing tab", () => {
    const { store, state } = harness();
    store.setState({
      backgroundViews: new Map([["first", state]]),
      activeSessionId: "next",
      workspaceTabs: [],
      activeWorkspaceTabId: "",
    });
    const other = store.getState();
    store.setState(terminalListPatch(other, other, [replacement]));
    const current = store.getState();
    expect(current.workspaceTabs).toEqual([]);
    expect(current.backgroundViews.get("first")?.workspaceTabs[0]?.targetId).toBe("b");
  });
  it("does not offer remote sessions or unverified copies", () => {
    const { state } = harness();
    expect(terminalOwner(state)).toBe("copy");
    for (const change of [{ sshHostId: "peer" }, { baselineRevision: "" }, { archived: true }])
      expect(
        terminalOwner({ ...state, sessions: state.sessions.map((s) => ({ ...s, ...change })) })
      ).toBe("");
  });
});
