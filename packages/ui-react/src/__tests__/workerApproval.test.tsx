import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished } from "vite-plus/test";
import {
  ApprovalRecordSchema,
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  PbApprovalStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  create,
  encodeProtoFrame,
  toBinary,
} from "@solir/protocol";
import { visibleProjectThreadId } from "@solir/stave";
import { setup, sessionId } from "../../../stave/src/testSupport/continuity";
import { StaveProvider, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { TaskDock } from "../components/conversation/OrchestrationStatusStrip";
import { OverviewDecision } from "../components/conversation/OverviewDecision";
import { useProjectThreads } from "../components/ui/useProjectActivity";
import { ApprovalDock } from "../components/portal/ThreadApproval";

const projectId = "docs";
const worker = "writer";
const request = {
  approvalId: "verify",
  runId: "docs-run",
  projectId,
  sessionId: worker,
  action: "make docs-check",
  status: PbApprovalStatus.PENDING,
};

function bootstrap() {
  const main = { id: sessionId, projectId, toolId: "codex" };
  const child = { ...main, id: worker, parentSessionId: sessionId, toolId: "agy" };
  const latestRun = { runId: request.runId, sessionId: worker, status: "waiting_approval" };
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      sessions: [main, { ...child, latestRun }, { ...child, id: "sibling" }],
      projects: [{ id: projectId, name: "Docs", dir: "/repo", mainSessionId: sessionId }],
      approvals: [request],
    })
  );
}

function Conversation() {
  const graph = useStaveGraph();
  const current = useSlice(visibleProjectThreadId);
  const row = useProjectThreads().find((item) => item.child?.id === worker);
  const binding = current && graph.sideChat?.(current);
  return (
    <>
      <TaskDock />
      {row && <OverviewDecision row={row} />}
      {binding && (
        <StaveProvider key={current} graph={binding}>
          <ApprovalDock inspector />
        </StaveProvider>
      )}
    </>
  );
}

afterEach(cleanup);
it.each([
  { status: PbApprovalStatus.APPROVED, receipt: "web:decision.approved" },
  { status: PbApprovalStatus.REJECTED, receipt: "web:decision.rejected" },
] as const)(
  "moves one signed slot between list and worker, then restores only $receipt",
  async ({ status, receipt }) => {
    const f = await setup({ [ClefOp.SESSION_BOOTSTRAP]: bootstrap }, true);
    onTestFinished(() => f.graph.dispose());
    const viewKey = f.state().sessionViewKey;
    const open = async (id?: string) =>
      act(async () => {
        await f.dispatch({ kind: "project.threads", pane: "threads", viewKey, id });
      });
    render(
      <StaveProvider graph={f.graph}>
        <Conversation />
      </StaveProvider>
    );
    await open();
    expect(screen.queryByTestId("approval-dock")).toBeNull();
    const overview = screen.getByTestId("solir-portal-approval-card");
    expect(overview.dataset.layout).toBe("overview");
    expect(overview.dataset.solirApproval).toBe(request.approvalId);
    await open(worker);
    expect(overview.isConnected).toBe(false);
    expect(f.state().activeSessionId).toBe(sessionId);
    expect(screen.getByTestId("solir-portal-approval-card").dataset.layout).toBe("thread");
    expect(screen.getByTestId("solir-portal-approval-card").dataset.solirApproval).toBe(
      request.approvalId
    );
    await open("sibling");
    expect(screen.queryByTestId("approval-dock")).toBeNull();
    expect(screen.queryByTestId("solir-portal-approval-card")).toBeNull();
    await open();
    expect(screen.getByTestId("solir-portal-approval-card").dataset.layout).toBe("overview");
    act(() =>
      f.emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.UNSPECIFIED,
          op: SyncDeltaOp.APPROVAL_UPDATED,
          sessionId: worker,
          payload: toBinary(
            ApprovalRecordSchema,
            create(ApprovalRecordSchema, { ...request, status })
          ),
        })
      )
    );
    expect(screen.queryByTestId("solir-portal-approval-card")).toBeNull();
    await open(worker);
    expect(screen.getByTestId("approval-dock").textContent).toContain(request.action);
    expect(screen.getByTestId("approval-dock").textContent).toContain(f.graph.i18n.t(receipt));
    expect(screen.queryByTestId("solir-portal-approval-card")).toBeNull();
    await open();
    expect(screen.queryByTestId("approval-dock")).toBeNull();
    expect(screen.queryByTestId("solir-portal-approval-card")).toBeNull();
    expect(f.state().activeSessionId).toBe(sessionId);
    expect(f.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  }
);
