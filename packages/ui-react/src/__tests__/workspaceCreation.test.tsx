import { afterEach, describe, expect, it, onTestFinished } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  BootstrapResponseSchema,
  ClefOp,
  CreateSessionRequestSchema,
  ProjectSchema,
  SessionSchema,
  create,
  fromBinary,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { parseExternalAppIntent } from "@solir/stave";
import { setup, sessionId } from "../../../stave/src/testSupport/continuity";
import { StaveProvider, useSlice } from "../primitives/StaveContext";
import { SidebarProjectsSection } from "../components/sidebar/SidebarProjectsSection";
import { ComposerContextStrip } from "../components/ComposerContextStrip";

const projectId = "repo";
const project = {
  id: projectId,
  name: "Guide",
  dir: "/qa/guide",
  mainSessionId: sessionId,
  branch: "main",
  coordinatorTool: "codex",
  isGitRepo: true,
};
const original = { id: sessionId, projectId, toolId: "codex", title: "Draft" };
const isolated = {
  ...original,
  id: "docs",
  title: "docs/quickstart",
  branch: "docs/quickstart",
  workspaceId: "docs",
  worktreePath: "/qa/worktrees/quickstart",
  worktreeMode: "worktree",
};

function createdSession(req: RpcRequest) {
  const input = fromBinary(CreateSessionRequestSchema, req.payload);
  if (input.workspaceBranch) return toBinary(SessionSchema, create(SessionSchema, isolated));
  const root = input.workspaceId;
  return toBinary(
    SessionSchema,
    create(SessionSchema, {
      ...original,
      id: "chat-" + root + "-" + req.reqId,
      title: input.title,
      workspaceId: root,
      worktreeMode: "linked",
    })
  );
}

async function start(withWorkspace = false) {
  const sessions = [original];
  if (withWorkspace) sessions.push(isolated);
  const fixture = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            sessions,
          })
        ),
      [ClefOp.SESSION_CREATE]: createdSession,
    },
    true
  );
  onTestFinished(() => fixture.graph.dispose());
  function creates() {
    return fixture
      .requests(ClefOp.SESSION_CREATE)
      .map((req) => fromBinary(CreateSessionRequestSchema, req.payload));
  }
  return { ...fixture, creates };
}

function Sidebar() {
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  return (
    <>
      <SidebarProjectsSection
        groups={projects.map((p) => ({ project: p, sessions }))}
        pending={new Set()}
        query=""
      />
      <ComposerContextStrip />
    </>
  );
}

async function open() {
  const fixture = await start();
  render(
    <StaveProvider graph={fixture.graph}>
      <Sidebar />
    </StaveProvider>
  );
  return fixture;
}

function click(id: string) {
  fireEvent.click(screen.getByTestId(id));
}

const add = "project-new-thread-repo";
const workspace = {
  kind: "session.workspace",
  projectId,
  target: { branch: "docs/quickstart" },
} as const;

afterEach(cleanup);

describe("Project workspace sessions", () => {
  it.each([true, false])(
    "respects a project choice through overlapping startup and runtime readiness, cancelled=%s",
    async (cancel) => {
      const f = await start();
      const next = {
        ...project,
        id: "next",
        name: "Next",
        dir: "/qa/next",
        mainSessionId: "main-next",
      };
      f.handlers[ClefOp.PROJECT_CREATE] = () =>
        toBinary(ProjectSchema, create(ProjectSchema, next));
      f.paused.add(ClefOp.SESSION_BOOTSTRAP);
      const loading = f.dispatch({ kind: "session.bootstrap" });
      const boot = f.requests(ClefOp.SESSION_BOOTSTRAP).at(-1)!;
      const ready = f.dispatch({ kind: "session.bootstrap" });
      const reload = f.requests(ClefOp.SESSION_BOOTSTRAP).at(-1)!;
      f.reply(reload.reqId, f.handlers[ClefOp.SESSION_BOOTSTRAP]!(reload));
      await ready;
      await f.dispatch({ kind: "ui.setNewProjectDialog", open: true });
      const creating = f.dispatch({
        kind: "project.create",
        name: next.name,
        dir: next.dir,
        coordinatorCli: "codex",
      });
      if (cancel) await f.dispatch({ kind: "ui.setNewProjectDialog", open: false });
      f.reply(boot.reqId, f.handlers[ClefOp.SESSION_BOOTSTRAP]!(boot));
      await Promise.all([loading, creating]);
      if (cancel) {
        expect(f.requests(ClefOp.PROJECT_CREATE)).toHaveLength(0);
        expect(f.state().activeProjectId).toBe(project.id);
        return;
      }
      expect(f.requests(ClefOp.PROJECT_CREATE)).toHaveLength(1);
      expect(f.state().activeProjectId).toBe(next.id);
      expect(f.state().activeSessionId).toBe(next.mainSessionId);
    }
  );
  it("cancels before creating, names a HEAD workspace, opens it again, and returns to the original", async () => {
    const f = await open();
    const plus = screen.getByTestId(add);
    expect(plus.hasAttribute("aria-haspopup")).toBe(false);
    expect(screen.getByTestId("workspace-location").textContent).toBe("Original folder");
    click(add);
    click("ws-add");
    expect(screen.getByText(/HEAD/)).toBeTruthy();
    expect(screen.getByTestId("ws-create").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(f.creates()).toHaveLength(0);
    click(add);
    click("ws-add");
    fireEvent.change(screen.getByTestId("ws-name"), { target: { value: " docs/quickstart " } });
    click("ws-create");
    await waitFor(() => expect(f.state().activeSessionId).toBe("docs"));
    expect(screen.queryByTestId("ws-name")).toBeNull();
    expect(f.creates()).toEqual([
      expect.objectContaining({
        projectId,
        toolId: "codex",
        workspaceBranch: isolated.branch,
        useWorktree: true,
        workspaceId: "",
        parentSessionId: "",
      }),
    ]);
    expect(screen.getByTestId("workspace-location").textContent).toBe("Isolated workspace");
    expect(screen.getByTestId("thread-worktree").title).toContain(isolated.worktreePath);
    const projectTitle = within(screen.getByTestId("solir-project-tree-repo")).getByRole("button", {
      name: "Guide",
    });
    expect(screen.queryByRole("button", { name: "main Original folder" })).toBeNull();
    const branch = screen.getByRole("button", { name: "docs/quickstart Isolated workspace" });
    expect(branch.getAttribute("aria-current")).toBe("true");
    expect(document.querySelectorAll('[data-session-id="docs"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-session-id="' + sessionId + '"]')).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Collapse threads in Guide" }));
    expect(screen.queryByRole("button", { name: "docs/quickstart Isolated workspace" })).toBeNull();
    expect(f.state().activeSessionId).toBe("docs");
    fireEvent.click(screen.getByRole("button", { name: "Expand threads in Guide" }));
    fireEvent.click(projectTitle);
    await waitFor(() => expect(f.state().activeSessionId).toBe(sessionId));
    click(add);
    click("ws-open");
    fireEvent.click(
      screen.getByRole("button", { name: /^docs\/quickstart Isolated workspace/, pressed: false })
    );
    await waitFor(() => expect(f.state().activeSessionId).toBe("docs"));
    expect(f.creates()).toHaveLength(1);
    expect(f.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });
  it("uses the selected root for additional chats, even when another linked chat is active", async () => {
    const f = await open();
    await act(async () => {
      await f.dispatch(workspace);
    });
    click(add);
    click("ws-chat");
    await waitFor(() => expect(f.state().activeSessionId).toMatch(/^chat-docs-/));
    const first = f.state().activeSessionId;
    expect(screen.getByTestId("thread-worktree").title).toContain(isolated.worktreePath);
    expect(f.creates()[1]).toMatchObject({
      workspaceId: "docs",
      useWorktree: false,
      workspaceBranch: "",
      parentSessionId: "",
    });
    click(add);
    click("ws-chat");
    await waitFor(() => expect(f.creates()[2]?.workspaceId).toBe("docs"));
    await waitFor(() => expect(f.state().activeSessionId).not.toBe(first));
    fireEvent.click(
      within(screen.getByTestId("solir-project-tree-repo")).getByRole("button", { name: "Guide" })
    );
    click(add);
    click("ws-chat");
    await waitFor(() => expect(f.state().activeSessionId).toMatch(/^chat-original-/));
    expect(f.creates()[3]?.workspaceId).toBe(sessionId);
    expect(screen.getByTestId("workspace-location").textContent).toBe("Original folder");
    expect(screen.queryByTestId("thread-worktree")).toBeNull();
  });
  it("creates only once and never steals focus after switching away and back", async () => {
    const f = await start(true);
    f.paused.add(ClefOp.SESSION_CREATE);
    const action = { kind: "session.workspace", projectId, target: { id: "docs" } } as const;
    const pending = f.dispatch(action);
    await f.dispatch(action);
    const [request] = f.requests(ClefOp.SESSION_CREATE);
    expect(f.creates()).toHaveLength(1);
    await f.dispatch({ kind: "session.select", sessionId: "docs" });
    await f.dispatch({ kind: "session.select", sessionId });
    f.reply(request!.reqId, createdSession(request!));
    await pending;
    expect(f.state().activeSessionId).toBe(sessionId);
    expect(f.state().sessions.some((s) => s.id.startsWith("chat-docs-"))).toBe(true);
  });
  it("rejects external calls, unbound targets and mismatched creation receipts", async () => {
    expect(() => parseExternalAppIntent(workspace)).toThrow();
    const f = await start();
    await f.dispatch({ kind: "session.workspace", projectId, target: { id: "missing" } });
    await f.dispatch({ kind: "session.workspace", projectId, target: { branch: " " } });
    expect(f.creates()).toHaveLength(0);
    await f.dispatch({ ...workspace, target: { branch: "docs/different" } });
    expect(f.state().activeSessionId).toBe(sessionId);
    expect(f.creates()).toHaveLength(1);
    f.handlers[ClefOp.SESSION_CREATE] = () =>
      toBinary(SessionSchema, create(SessionSchema, { ...isolated, sideChat: true }));
    await f.dispatch(workspace);
    expect(f.state().activeSessionId).toBe(sessionId);
  });
});
