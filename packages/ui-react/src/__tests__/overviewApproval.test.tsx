import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  ApprovalRecordSchema,
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  PbApprovalStatus,
  PbExecutionEnvironment,
  SessionSchema,
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  create,
  encodeProtoFrame,
  toBinary,
} from "@solir/protocol";
import { projectThreads, type ProjectThread } from "@solir/stave";
import { sessionId, setup } from "../../../stave/src/testSupport/continuity";
import { OverviewDecision } from "../components/conversation/OverviewDecision";
import { useProjectThreads } from "../components/ui/useProjectActivity";
import { ApprovalDock } from "../components/portal/ThreadApproval";
import { StaveProvider } from "../primitives/StaveContext";

const projectId = "library";
const main = { id: sessionId, projectId, toolId: "codex" };
const worker = { id: "writer", projectId, parentSessionId: sessionId, toolId: "agy" };
const latestRun = { runId: "current", sessionId: worker.id, status: "waiting_approval" };
const pending = {
  approvalId: "current-check",
  projectId,
  sessionId: worker.id,
  status: PbApprovalStatus.PENDING,
  runId: latestRun.runId,
  action: "make docs-check",
  impactScope: "Documentation",
};

const unrelated = [
  { ...pending, approvalId: "earlier", runId: "old" },
  { ...pending, approvalId: "other", projectId: "elsewhere" },
  { ...pending, approvalId: "unbound", sessionId: "" },
  { ...pending, approvalId: "main", sessionId },
  { ...pending, approvalId: "done", status: PbApprovalStatus.APPROVED },
];

async function environment(
  approvals = [...unrelated, pending],
  run: typeof latestRun | null = latestRun
) {
  const bootstrap = () =>
    toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        daemonEpoch: 1n,
        projects: [
          {
            id: projectId,
            name: "Library",
            dir: "/repo",
            branch: "main",
            mainSessionId: sessionId,
          },
        ],
        sessions: [main, { ...worker, latestRun: run ?? undefined }],
        approvals,
      })
    );
  const f = await setup({ [ClefOp.SESSION_BOOTSTRAP]: bootstrap }, true);
  onTestFinished(() => f.graph.dispose());
  const viewKey = f.state().sessionViewKey;
  await f.dispatch({ kind: "project.threads", viewKey, pane: "threads" });
  const update = (op: SyncDeltaOp, payload: Uint8Array, id: string) =>
    act(() =>
      f.emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, { op, sessionId: id, payload })
      )
    );
  return { ...f, viewKey, update };
}

function Decision() {
  const row = useProjectThreads().find((item) => item.child?.id === worker.id);
  if (!row) return null;
  return <OverviewDecision row={row} />;
}

function card() {
  return screen.queryByTestId("solir-portal-approval-card");
}

afterEach(cleanup);

it("binds the exact project action to a visible list and leaves decisions to the host", async () => {
  const { graph, dispatch, viewKey, requests } = await environment();
  const view = render(
    <StaveProvider graph={graph}>
      <Decision />
    </StaveProvider>
  );
  expect(card()?.dataset.solirApproval).toBe(pending.approvalId);
  expect(screen.getByTestId("overview-decision").textContent).toContain("Antigravity");
  expect(screen.getByText("Library · main")).toBeTruthy();
  expect(screen.getByText(pending.action)).toBeTruthy();
  expect(screen.getByText(pending.impactScope)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  await act(() => dispatch({ kind: "approval.openModal", approvalId: "unbound" }));
  expect(card()).toBeNull();
  await act(() => dispatch({ kind: "approval.openModal", approvalId: null }));
  expect(card()?.dataset.solirApproval).toBe(pending.approvalId);
  await act(() => dispatch({ kind: "project.threads", pane: "files", viewKey }));
  expect(card()).toBeNull();
  await act(() => dispatch({ kind: "project.threads", pane: "threads", viewKey }));
  await act(() => dispatch({ kind: "ui.toggleSummary", open: false }));
  expect(card()).toBeNull();
  await act(() => dispatch({ kind: "ui.toggleSummary", open: true }));
  expect(card()?.dataset.solirApproval).toBe(pending.approvalId);
  await act(() => dispatch({ kind: "nav.setTab", tab: "settings" }));
  expect(card()).toBeNull();
  await act(() => dispatch({ kind: "nav.setTab", tab: "chat" }));
  expect(card()?.dataset.solirApproval).toBe(pending.approvalId);
  view.rerender(
    <StaveProvider
      graph={graph}
      registry={{ registeredIds: new Set(["solir.security-modal"]), setSlot: vi.fn() }}
    >
      <Decision />
    </StaveProvider>
  );
  expect(card()).toBeNull();
  expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
});

it("requires a pending record even if the latest turn reports that the worker is waiting", async () => {
  const { graph, state } = await environment(unrelated);
  expect(projectThreads(state())[0]?.status).toBe("waiting_approval");
  render(
    <StaveProvider graph={graph}>
      <Decision />
    </StaveProvider>
  );
  expect(screen.queryByTestId("overview-decision")).toBeNull();
});

it("uses the same activity for the list, thread and receipt before a turn snapshot arrives", async () => {
  const { graph, update, dispatch, viewKey } = await environment([pending], null);
  const activity = (runId: string) =>
    update(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          id: worker.id,
          parentSessionId: sessionId,
          childSessionId: worker.id,
          runId,
          status: SubagentStatus.WAITING_APPROVAL,
        })
      ),
      sessionId
    );
  const view = render(
    <StaveProvider graph={graph}>
      <Decision />
    </StaveProvider>
  );
  expect(screen.getByTestId("solir-portal-approval-card").dataset.solirApproval).toBe(
    pending.approvalId
  );
  activity("replacement");
  expect(screen.queryByTestId("overview-decision")).toBeNull();
  activity(pending.runId);
  expect(screen.getByTestId("solir-portal-approval-card").dataset.solirApproval).toBe(
    pending.approvalId
  );
  await act(() => dispatch({ kind: "project.threads", pane: "threads", viewKey, id: worker.id }));
  const binding = graph.sideChat?.(worker.id);
  if (!binding) throw new Error("Missing worker binding");
  view.rerender(
    <StaveProvider graph={binding}>
      <ApprovalDock inspector />
    </StaveProvider>
  );
  expect(card()?.dataset.solirApproval).toBe(pending.approvalId);
  activity("replacement");
  expect(card()).toBeNull();
  activity(pending.runId);
  update(
    SyncDeltaOp.APPROVAL_UPDATED,
    toBinary(
      ApprovalRecordSchema,
      create(ApprovalRecordSchema, {
        ...pending,
        status: PbApprovalStatus.REJECTED,
      })
    ),
    worker.id
  );
  expect(card()).toBeNull();
  expect(screen.getByTestId("approval-dock").textContent).toContain(
    graph.i18n.t("web:decision.rejected")
  );
  activity("replacement");
  expect(screen.queryByTestId("approval-dock")).toBeNull();
});

it.each([
  { projectId: "other" },
  { parentSessionId: "not-main" },
  { executionEnv: PbExecutionEnvironment.REMOTE },
  { sideChat: true },
  { archived: true },
  { latestRun: { ...latestRun, runId: "replacement" } },
])("retires a mounted row when its owner changes to %o", async (change) => {
  const { graph, update, state } = await environment([pending]);
  const row = projectThreads(state())[0];
  if (!row) throw new Error("Missing project worker");
  const show = (entry: ProjectThread) => (
    <StaveProvider graph={graph}>
      <OverviewDecision row={entry} />
    </StaveProvider>
  );
  const view = render(show(row));
  const slot = screen.getByTestId("solir-portal-approval-card");
  update(
    SyncDeltaOp.SESSION_UPDATED,
    toBinary(SessionSchema, create(SessionSchema, { ...worker, latestRun, ...change })),
    worker.id
  );
  expect(slot.isConnected).toBe(false);
  const child = state().sessions.find((item) => item.id === worker.id);
  view.rerender(show({ ...row, child }));
  expect(screen.queryByTestId("overview-decision")).toBeNull();
});
