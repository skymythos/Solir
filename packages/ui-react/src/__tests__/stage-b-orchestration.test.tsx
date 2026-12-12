import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  AuditReceiptSchema,
  AuditReceiptsListResponseSchema,
  ClefOp,
  DagSnapshotSchema,
  DagTaskStatus,
  DecisionGateSchema,
  FRAME_KIND,
  GuardianDecisionKind,
  GuardianPolicySchema,
  RiskLevel,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionQueueListResponseSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  TrustEntryKind,
  TrustEntryStatus,
  TrustLedgerListResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerDock } from "../components/ComposerDock";
import { SidebarPinnedThreads } from "../components/SidebarPinnedThreads";
import { SettingsPage } from "../components/settings/SettingsPage";
import { RichDiffView } from "../components/workbench/RichDiffView";
import { ProjectDagBoardPanel } from "../components/workspace/ProjectDagBoardPanel";
import { matchAdeShortcut } from "../lib/adeShortcuts";

afterEach(cleanup);

function makeStageBGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];

  const emit = (ab: ArrayBuffer) => {
    for (const cb of listeners) cb(ab);
  };

  const respond = (reqId: string, payload: Uint8Array) => {
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
      )
    );
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        if (req.op === ClefOp.AUDIT_RECEIPTS_LIST) {
          respond(
            req.reqId,
            toBinary(
              AuditReceiptsListResponseSchema,
              create(AuditReceiptsListResponseSchema, {
                guardianPolicy: create(GuardianPolicySchema, {
                  enabled: true,
                  allowLowRiskWorkspaceReads: true,
                  allowLowRiskWorkspaceWrites: false,
                }),
                receipts: [
                  create(AuditReceiptSchema, {
                    receiptId: "rcpt-1",
                    sessionId: "sess-1",
                    projectId: "proj-1",
                    actionKind: "network_egress",
                    targetResource: "api.example.com",
                    riskLevel: RiskLevel.CRITICAL,
                    decision: GuardianDecisionKind.ESCALATE_HUMAN,
                    reviewer: "kernel_redline",
                    rationale: "network egress is a kernel redline",
                    serverStampHex: "deadbeef12345678",
                    createdAt: "2026-12-13T00:00:00Z",
                  }),
                ],
              })
            )
          );
          continue;
        }
        if (req.op === ClefOp.TRUST_LEDGER_LIST) {
          respond(
            req.reqId,
            toBinary(
              TrustLedgerListResponseSchema,
              create(TrustLedgerListResponseSchema, {
                entries: [
                  {
                    id: "hook-pre-tool",
                    kind: TrustEntryKind.LIFECYCLE_HOOK,
                    subjectPath: "solir.yaml",
                    contentSha256: "abcdef1234567890",
                    trustedSha256: "abcdef1234567890",
                    status: TrustEntryStatus.TRUSTED,
                    capabilities: ["workspace_read"],
                    updatedAt: "2026-12-13T00:00:00Z",
                  },
                ],
              })
            )
          );
          continue;
        }
        if (req.op === ClefOp.ORCHESTRATION_GATE_RESOLVE) {
          respond(
            req.reqId,
            toBinary(
              DecisionGateSchema,
              create(DecisionGateSchema, {
                id: "gate-1",
                projectId: "proj-1",
                title: "Approve Deploy",
                prompt: "Confirm rollout",
                resolved: true,
                approved: true,
                resolvedBy: "local_host",
                resolvedAt: "2026-12-13T00:01:00Z",
              })
            )
          );
          continue;
        }
        respond(req.reqId, new Uint8Array());
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString() {}, remove() {} },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  const pushDelta = (op: SyncDeltaOp, sessionId: string, payload: Uint8Array) => {
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.ORCHESTRATION,
          epoch: 1n,
          seq: 1n,
          op,
          sessionId,
          payload,
          timestampUnixMs: BigInt(Date.now()),
        })
      )
    );
  };

  return { graph, sentOps, pushDelta };
}

describe("Stage B orchestration UI surfaces", () => {
  it("renders built-in slash commands and queued follow-up tray in ComposerDock", async () => {
    const { graph, pushDelta } = makeStageBGraph();
    const sid = graph.getState().activeSessionId;
    pushDelta(
      SyncDeltaOp.QUEUE_UPDATED,
      sid,
      toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, {
          sessionId: sid,
          items: [
            {
              id: "qm-1",
              sessionId: sid,
              prompt: "Verify formal proofs after refactor",
              model: "",
              effort: "",
              attachments: [],
              position: 0,
              createdAt: "2026-12-13T00:00:00Z",
            },
          ],
        })
      )
    );

    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );

    expect(view.getByText("Verify formal proofs after refactor")).toBeTruthy();

    const textarea = view.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "/ap" } });
    expect(view.getByText("/approve")).toBeTruthy();
  });

  it("matches Cmd+1 shortcut to pinned thread and renders SidebarPinnedThreads", () => {
    const { graph } = makeStageBGraph();
    const stateWithPinned = {
      ...graph.getState(),
      sessions: [
        {
          id: "sess-pin-1",
          title: "Pinned Architecture Audit",
          cli: "claude",
          permissionMode: "standard" as const,
          epoch: 1,
          lastSeq: 1,
          eventCount: 1,
          pendingApproval: false,
          updatedAt: "2026-12-13T00:00:00Z",
          pinned: true,
        },
      ],
    };

    const intent = matchAdeShortcut(
      { key: "1", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
      stateWithPinned
    );
    expect(intent).toEqual({ kind: "session.select", sessionId: "sess-pin-1" });

    const { container } = render(
      <StaveProvider graph={graph}>
        <SidebarPinnedThreads />
      </StaveProvider>
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders DAG tasks, WorktreeDrift, ExitProof badges, and resolves gates", async () => {
    const { graph, sentOps, pushDelta } = makeStageBGraph();
    pushDelta(
      SyncDeltaOp.DAG_UPDATED,
      "",
      toBinary(
        DagSnapshotSchema,
        create(DagSnapshotSchema, {
          projectId: "proj-1",
          revision: 2n,
          gates: [
            {
              id: "gate-1",
              projectId: "proj-1",
              title: "Approve Deploy",
              prompt: "Confirm rollout",
              resolved: false,
              approved: false,
              resolvedBy: "",
              resolvedAt: "",
            },
          ],
          tasks: [
            {
              id: "task-1",
              projectId: "proj-1",
              title: "Harden auth tests",
              sessionId: "sess-1",
              toolId: "codex",
              dependsOn: ["task-0"],
              gateId: "gate-1",
              status: DagTaskStatus.COMPLETED,
              worktreeDrifted: true,
              baseCommit: "abc1234",
              exitProof: {
                exitCode: 0,
                outputSha256: "9988776655443322",
                finishedAtUnixMs: 1797094800000n,
                proven: true,
              },
              updatedAt: "2026-12-13T00:00:00Z",
            },
          ],
        })
      )
    );

    const view = render(
      <StaveProvider graph={graph}>
        <ProjectDagBoardPanel
          project={{
            id: "proj-1",
            name: "Solir",
            dir: "/tmp/solir",
            branch: "main",
            coordinatorCli: "claude",
            isGitRepo: true,
            archived: false,
          }}
        />
      </StaveProvider>
    );

    expect(view.getByText("Harden auth tests")).toBeTruthy();
    expect(view.getByText("Worktree Drift")).toBeTruthy();
    expect(view.getByText(/Exit Proven/)).toBeTruthy();

    fireEvent.click(view.getByText("Approve Gate"));
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.ORCHESTRATION_GATE_RESOLVE);
    });
  });

  it("batches inline diff review notes and renders Audit & Cost settings tab", async () => {
    const { graph, sentOps } = makeStageBGraph();
    await graph.dispatcher.dispatch({
      kind: "review.addDiffNote",
      projectId: "proj-1",
      filePath: "src/auth.ts",
      lineNumber: 12,
      lineText: "+const token = raw;",
      comment: "Never pass raw token through wire payload",
    });

    const diffView = render(
      <StaveProvider graph={graph}>
        <RichDiffView />
      </StaveProvider>
    );
    expect(diffView.getByTestId("solir-rich-diff-view")).toBeTruthy();
    diffView.unmount();

    await graph.dispatcher.dispatch({ kind: "nav.setSettingsSection", section: "audit" });
    await graph.dispatcher.dispatch({ kind: "governance.refreshAudit" });
    await graph.dispatcher.dispatch({ kind: "governance.refreshTrustLedger" });

    const settingsView = render(
      <StaveProvider graph={graph}>
        <SettingsPage />
      </StaveProvider>
    );
    await waitFor(() => {
      expect(settingsView.getByText("Ed25519 Stamped")).toBeTruthy();
      expect(settingsView.getByText("hook-pre-tool")).toBeTruthy();
    });
    expect(sentOps).toContain(ClefOp.AUDIT_RECEIPTS_LIST);
    expect(sentOps).toContain(ClefOp.TRUST_LEDGER_LIST);
  });
});
