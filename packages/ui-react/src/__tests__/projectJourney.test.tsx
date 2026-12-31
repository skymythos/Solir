import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  AutomationRunHistoryRequestSchema,
  AutomationRunHistoryResponseSchema,
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  PbApprovalStatus,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectMemoryResponseSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  UserInputRequestSchema,
  TurnEventSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  toBinary,
} from "@solir/protocol";
import { sessionId, setup } from "../../../stave/src/testSupport/continuity";
import { StaveProvider, SolirWorkspace } from "../index";

afterEach(cleanup);
const host = () => document.querySelectorAll("[data-solir-approval]");

const projectId = "guide";
const main = { id: sessionId, projectId, title: "Project conversation", toolId: "codex" };
const source = "handbook.md";
const updatedAt = new Date().toISOString();
const project = {
  id: projectId,
  mainSessionId: sessionId,
  name: "Guide",
  dir: "/repo",
  branch: "main",
};
const check = {
  approvalId: "check",
  projectId,
  sessionId: "verify",
  status: PbApprovalStatus.PENDING,
  runId: "verify-run",
  action: "make docs-check",
  impactScope: "Documentation",
};

function worker(id: string, title: string, status = "running", toolId = "claude") {
  return {
    id,
    title,
    parentSessionId: sessionId,
    projectId,
    toolId,
    updatedAt,
    eventCount: 1,
    epoch: 1n,
    lastSeq: 1n,
    latestRun: { sessionId: id, runId: id + "-run", status, acceptedSeq: 1n },
  };
}

const docs = worker("docs", "Update the guide");
const api = worker("api", "Update types", "running", "codex");
const verify = {
  ...worker("verify", "Check examples", "waiting_approval", "agy"),
  workspaceId: sessionId,
  worktreeMode: "linked",
};

const scheduled = [
  {
    id: "one",
    projectId,
    name: "Evening check",
    triggerKind: "cron",
    schedule: "0 17 * * *",
    enabled: true,
  },
  { id: "two", projectId, name: "Tomorrow only", triggerKind: "one_shot", enabled: false },
  { id: "manual", projectId, name: "Private command", triggerKind: "manual" },
  { id: "other", projectId: "other", name: "Other team", triggerKind: "cron" },
];

async function projectView(automations: typeof scheduled = []) {
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            sessions: [main, docs, api, verify],
            approvals: [check],
            automations,
          })
        ),
      [ClefOp.AUTOMATIONS_RUN_HISTORY]: () =>
        toBinary(
          AutomationRunHistoryResponseSchema,
          create(AutomationRunHistoryResponseSchema, {})
        ),
      [ClefOp.SESSION_LOAD_BLOCKS]: (req) => {
        const { sessionId: id } = fromBinary(LoadSessionBlocksRequestSchema, req.payload);
        return toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: id,
            epoch: 1n,
            latestSeq: 1n,
            blocks: [
              {
                id: id + "-block",
                sessionId: id,
                kind: PbStreamBlockKind.TEXT,
                role: PbStreamBlockRole.ASSISTANT,
                content: "History for " + id,
                meta: { turnId: id + "-run", eventSeq: 1n },
              },
            ],
          })
        );
      },
      [ClefOp.PROJECT_LIST_FILES]: () =>
        toBinary(
          ListFilesResponseSchema,
          create(ListFilesResponseSchema, { files: [{ name: source, path: source }] })
        ),
      [ClefOp.PROJECT_READ_FILE]: () =>
        toBinary(
          ReadFileResponseSchema,
          create(ReadFileResponseSchema, { relPath: source, content: "Guide excerpt" })
        ),
      [ClefOp.PROJECT_MEMORY_GET]: () =>
        toBinary(
          ProjectMemoryResponseSchema,
          create(ProjectMemoryResponseSchema, { projectId, content: "Keep examples runnable." })
        ),
      [ClefOp.PROJECT_ARTIFACTS_LIST]: () =>
        toBinary(
          ListProjectArtifactsResponseSchema,
          create(ListProjectArtifactsResponseSchema, {
            projectId,
            artifacts: [
              {
                path: "report.md",
                title: "Report",
                producerThreadId: docs.id,
                producerTitle: docs.title,
              },
            ],
          })
        ),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  await env.dispatch({ kind: "project.select", projectId });
  await env.dispatch({ kind: "composer.seedDraft", text: "Next project request" });
  render(
    <StaveProvider graph={env.graph}>
      <SolirWorkspace />
    </StaveProvider>
  );
  const tree = within(screen.getByTestId("solir-project-tree-" + projectId));
  const workerRow = (id: string) => tree.getByTestId("sidebar-task-" + id);
  const finish = (row: typeof docs) =>
    act(() =>
      env.emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          op: SyncDeltaOp.TURN_COMPLETED,
          sessionId: row.id,
          payload: toBinary(
            TurnEventSchema,
            create(TurnEventSchema, { ...row.latestRun, status: "done" })
          ),
        })
      )
    );
  return { ...env, tree, workerRow, finish };
}

it("keeps the same count and one active approval while collapsing, inspecting and returning", async () => {
  const { tree, workerRow, state, finish } = await projectView();
  expect(tree.getByTestId("sidebar-running").textContent).toBe("2");
  expect(tree.getByTestId("sidebar-attention")).toBeTruthy();
  expect(
    within(screen.getByTestId("threads-working")).getAllByRole("button", { name: /^Review Update/ })
  ).toHaveLength(2);
  expect(host()).toHaveLength(1);
  expect(screen.getByTestId("threads-waiting").contains(host()[0]!)).toBe(true);
  fireEvent.click(tree.getByTestId("sidebar-expand"));
  expect(tree.queryByTestId("sidebar-task-docs")).toBeNull();
  finish(api);
  expect(state().sessions.find((s) => s.id === api.id)?.latestRun?.status).toBe("done");
  expect(state().streamingBySession[api.id]).toBeFalsy();
  await waitFor(() => expect(tree.getByTestId("sidebar-running").textContent).toBe("1"));
  fireEvent.click(tree.getByTestId("sidebar-expand"));
  fireEvent.click(workerRow(verify.id));
  const detail = within(await screen.findByTestId("project-thread-conversation"));
  expect(detail.getByTestId("workspace-location").textContent).toBe("Original folder");
  expect(workerRow(verify.id).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByTestId("overview-decision")).toBeNull();
  expect(host()).toHaveLength(1);
  fireEvent.click(tree.getByTestId("sidebar-activity"));
  expect(screen.queryByTestId("project-thread-conversation")).toBeNull();
  expect(screen.getByTestId("overview-decision").contains(host()[0]!)).toBe(true);
  expect(host()).toHaveLength(1);
  expect(state().activeSessionId).toBe(sessionId);
  expect(state().composerDraft).toBe("Next project request");
});

it("opens only the chosen history, previews a project file, and returns from an output to its owner", async () => {
  const { tree, workerRow, state, pages, requests } = await projectView();
  const readers = () =>
    pages()
      .map((req) => req.sessionId)
      .filter((id) => id !== sessionId);
  expect(readers()).toEqual([]);
  fireEvent.click(workerRow(docs.id));
  expect(await screen.findByText("History for docs")).toBeTruthy();
  expect(readers()).toEqual([docs.id]);
  fireEvent.click(screen.getByTestId("project-pane-files"));
  expect(await screen.findByText("Keep examples runnable.")).toBeTruthy();
  expect(screen.queryByTestId("overview-decision")).toBeNull();
  expect(requests(ClefOp.PROJECT_READ_FILE)).toHaveLength(0);
  fireEvent.click(await screen.findByTestId("source-" + source));
  expect(await screen.findByText("Guide excerpt")).toBeTruthy();
  fireEvent.click(screen.getByTestId("artifact-producer-docs"));
  expect(await screen.findByText("History for docs")).toBeTruthy();
  expect(tree.getByTestId("sidebar-task-docs").getAttribute("aria-pressed")).toBe("true");
  expect(readers()).toEqual([docs.id]);
  fireEvent.click(screen.getByTestId("project-pane-threads"));
  expect(state().projectThreads.selectedId).toBe("");
  expect(state().composerDraft).toBe("Next project request");
  expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
});

it("shows only this project's scheduled work and keeps the turn draft and approval when returning", async () => {
  const { requests, state } = await projectView(scheduled);
  fireEvent.click(screen.getByRole("button", { name: "More project tabs" }));
  fireEvent.click(await screen.findByRole("button", { name: "Scheduled tasks" }));
  const panel = within(await screen.findByTestId("project-scheduled"));
  expect(panel.queryByText("Other team")).toBeNull();
  expect(panel.queryByText("Private command")).toBeNull();
  expect(panel.getByText("Tomorrow only")).toBeTruthy();
  fireEvent.click(panel.getByText("Evening check"));
  await panel.findByTestId("solir-automation-history-drawer");
  const [history] = requests(ClefOp.AUTOMATIONS_RUN_HISTORY);
  expect(fromBinary(AutomationRunHistoryRequestSchema, history!.payload).automationId).toBe("one");
  expect(requests(ClefOp.AUTOMATIONS_UPSERT)).toHaveLength(0);
  fireEvent.click(screen.getByTestId("project-pane-threads"));
  await waitFor(() => expect(host()).toHaveLength(1));
  expect(state().composerDraft).toBe("Next project request");
});

function question(runId: string) {
  return encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
    reqId: "request-" + runId,
    op: ClefOp.USER_INPUT_REQUEST,
    payload: toBinary(
      UserInputRequestSchema,
      create(UserInputRequestSchema, {
        requestId: "format",
        sessionId: docs.id,
        runId,
        questions: [{ id: "format", question: "Which format?", options: [{ label: "Markdown" }] }],
      })
    ),
  });
}

it("counts an ordinary worker question separately from its sibling's permission request", async () => {
  const { tree, workerRow, state, emit } = await projectView();
  await act(async () => emit(question(docs.latestRun.runId)));
  expect(tree.getByTestId("sidebar-running").textContent).toBe("1");
  const waiting = within(screen.getByTestId("threads-waiting"));
  expect(waiting.getByRole("button", { name: "Review Update the guide" })).toBeTruthy();
  expect(host()).toHaveLength(1);
  expect(screen.queryByText("Which format?")).toBeNull();
  fireEvent.click(workerRow(docs.id));
  const card = within(await screen.findByTestId("solir-portal-user-input-card"));
  expect(card.getByText("Which format?")).toBeTruthy();
  expect(host()).toHaveLength(0);
  fireEvent.click(card.getByRole("button", { name: /Markdown/ }));
  fireEvent.click(card.getByRole("button", { name: /Submit/ }));
  await waitFor(() => expect(state().pendingUserInputBySession[docs.id]).toBeUndefined());
  expect(tree.getByTestId("sidebar-running").textContent).toBe("2");
  fireEvent.click(tree.getByTestId("sidebar-activity"));
  expect(host()).toHaveLength(1);
  expect(state().composerDraft).toBe("Next project request");
});

it("keeps a late answer out of a reused thread even with an identical question ID", async () => {
  const { graph, tree, state, workerRow, finish, emit } = await projectView();
  await act(async () => emit(question(docs.latestRun.runId)));
  fireEvent.click(workerRow(docs.id));
  const binding = graph.sideChat?.(docs.id);
  expect(binding).toBeTruthy();
  expect(await screen.findByText("Which format?")).toBeTruthy();
  finish(docs);
  expect(state().pendingUserInputBySession.docs).toBeUndefined();
  expect(screen.queryByText("Which format?")).toBeNull();
  const next = { ...docs.latestRun, runId: "second", acceptedSeq: 2n };
  await act(async () => {
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        op: SyncDeltaOp.TURN_STARTED,
        sessionId: docs.id,
        payload: toBinary(TurnEventSchema, create(TurnEventSchema, next)),
      })
    );
    emit(question(next.runId));
  });
  expect(await screen.findByText("Which format?")).toBeTruthy();
  await act(async () =>
    binding!.dispatcher.dispatch({
      kind: "portal.respondUserInput",
      requestId: "format",
      sessionId: docs.id,
      runId: docs.latestRun.runId,
      answers: { format: ["Old answer"] },
      dismissed: false,
    })
  );
  expect(tree.getByTestId("sidebar-running").textContent).toBe("1");
  expect(state().pendingUserInputBySession[docs.id]?.runId).toBe(next.runId);
  expect(screen.getByText("Which format?")).toBeTruthy();
});

it("posts one private project notice for a new question away from chat and no replay on return", async () => {
  const { graph, host: primary, dispatch, emit, finish, state } = await projectView();
  const notices: string[][] = [];
  primary.native.hostUI.notify = (title, body) => notices.push([title, body]);
  expect(graph.projectNotices?.read(projectId)).toBe("important");
  await act(() => dispatch({ kind: "nav.setTab", tab: "settings" }));
  await act(async () => emit(question(docs.latestRun.runId)));
  expect(notices).toEqual([["Guide", "A thread is waiting for your reply."]]);
  await act(async () => emit(question("stale-run")));
  expect(state().pendingUserInputBySession.docs?.runId).toBe(docs.latestRun.runId);
  finish(api);
  await act(() => dispatch({ kind: "nav.setTab", tab: "chat" }));
  expect(notices).toHaveLength(1);
  finish(docs);
  expect(notices).toHaveLength(1);
});

it("honors per-project thread completion and off settings without duplicate or foreground notices", async () => {
  const { graph, host: primary, finish, dispatch, emit } = await projectView();
  const notices: string[] = [];
  primary.native.hostUI.notify = (_, body) => notices.push(body);
  graph.projectNotices?.save(projectId, "all");
  expect(graph.projectNotices?.read("other")).toBe("important");
  await act(async () => emit(question(docs.latestRun.runId)));
  expect(notices).toEqual([]);
  await act(() => dispatch({ kind: "nav.setTab", tab: "settings" }));
  finish(api);
  finish(api);
  expect(notices).toEqual(["A thread finished its turn."]);
  graph.projectNotices?.save(projectId, "off");
  finish(docs);
  expect(notices).toHaveLength(1);
});

it("changes the per-project notice preference from the project menu", async () => {
  const { tree, graph } = await projectView();
  fireEvent.contextMenu(tree.getByText("Guide"));
  const submenu = await screen.findByText("Notifications");
  fireEvent.keyDown(submenu, { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Off" }));
  expect(graph.projectNotices?.read(projectId)).toBe("off");
});
