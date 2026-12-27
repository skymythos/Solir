import { beforeAll, afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  AuditReceiptSchema,
  AuditReceiptsListResponseSchema,
  ClefOp,
  ContextUsageSchema,
  DagDispatchRequestSchema,
  DagDispatchResponseSchema,
  DagGateCreateRequestSchema,
  DagSnapshotSchema,
  DagTaskStatus,
  DecisionGateSchema,
  FRAME_KIND,
  GuardianDecisionKind,
  GuardianPolicySchema,
  LoadSessionBlocksResponseSchema,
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
  fromBinary,
  toArrayBuffer,
  toBinary,
  type DagDispatchRequest,
  type DagGateCreateRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerDock } from "../components/ComposerDock";
import { SidebarPinnedThreads } from "../components/sidebar/SidebarPinnedThreads";
import { SettingsPage } from "../components/settings/SettingsPage";
import { AuditTelemetrySettingsSection } from "../components/settings/AuditTelemetrySettingsSection";
import { RichDiffView } from "../components/workbench/RichDiffView";
import { ProjectDagBoardPanel } from "../components/workspace/ProjectDagBoardPanel";
import { matchAdeShortcut } from "../lib/adeShortcuts";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

function makeStageBGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const dispatchedTasks: DagDispatchRequest[] = [];
  const createdGates: DagGateCreateRequest[] = [];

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

  const rpcHandlers: Readonly<Record<number, (payload: Uint8Array) => Uint8Array>> = {
    [ClefOp.AUDIT_RECEIPTS_LIST]: () =>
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
      ),
    [ClefOp.TRUST_LEDGER_LIST]: () =>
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
      ),
    [ClefOp.ORCHESTRATION_GATE_CREATE]: (payload) => {
      const input = fromBinary(DagGateCreateRequestSchema, payload);
      createdGates.push(input);
      return toBinary(
        DecisionGateSchema,
        create(DecisionGateSchema, {
          id: input.gateId || "gate-new-1",
          projectId: input.projectId,
          title: input.title,
          prompt: input.prompt,
          resolved: false,
          approved: false,
        })
      );
    },
    [ClefOp.ORCHESTRATION_DAG_DISPATCH]: (payload) => {
      const input = fromBinary(DagDispatchRequestSchema, payload);
      dispatchedTasks.push(input);
      return toBinary(
        DagDispatchResponseSchema,
        create(DagDispatchResponseSchema, {
          refused: false,
          task: {
            id: input.taskId || "task-new-1",
            projectId: input.projectId,
            title: input.title,
            prompt: input.prompt,
            sessionId: "sess-wt-new",
            toolId: input.toolId,
            dependsOn: input.dependsOn,
            gateId: input.gateId,
            useWorktree: input.useWorktree,
            status: DagTaskStatus.READY,
          },
        })
      );
    },
    [ClefOp.SESSION_LOAD_BLOCKS]: () =>
      toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, { blocks: [], hasMore: false })
      ),
    [ClefOp.ORCHESTRATION_GATE_RESOLVE]: () =>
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
      ),
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        const handler = rpcHandlers[req.op];
        if (handler) {
          respond(req.reqId, handler(req.payload));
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

  const graph = createObjectGraph({
    native,
    capabilities,
    seedBlocks: { "stage-b-orchestration": [] },
  });
  let deltaSeq = 0n;
  const pushDelta = (op: SyncDeltaOp, sessionId: string, payload: Uint8Array) => {
    deltaSeq += 1n;
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.ORCHESTRATION,
          epoch: 1n,
          seq: deltaSeq,
          op,
          sessionId,
          payload,
          timestampUnixMs: BigInt(Date.now()),
        })
      )
    );
  };

  return { graph, sentOps, dispatchedTasks, createdGates, pushDelta };
}

const originalScroll = HTMLElement.prototype.scrollIntoView;
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = () => undefined;
});
afterAll(() => {
  HTMLElement.prototype.scrollIntoView = originalScroll;
});

describe("Stage B orchestration UI surfaces", () => {
  it("renders built-in slash commands with a pending follow-up tray in ComposerDock", async () => {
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
    expect(view.getByText("Paused")).toBeTruthy();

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
    expect(intent).toEqual({ kind: "session.select", sessionId: "sess-pin-1", fromPinned: true });

    const { container } = render(
      <StaveProvider graph={graph}>
        <SidebarPinnedThreads sessions={[]} favorites={[]} pending={new Set()} />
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
    expect(view.getByText("Branch Updated")).toBeTruthy();
    expect(view.getByText(/Verified/)).toBeTruthy();

    fireEvent.click(view.getByText("Approve"));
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
      expect(settingsView.getByText("Verified")).toBeTruthy();
      expect(settingsView.getByText("hook-pre-tool")).toBeTruthy();
    });
    expect(sentOps).toContain(ClefOp.AUDIT_RECEIPTS_LIST);
    expect(sentOps).toContain(ClefOp.TRUST_LEDGER_LIST);
  });

  it("creates DAG decision gates, dispatches with dependencies/gate/useWorktree, and jumps to task session", async () => {
    const { graph, sentOps, dispatchedTasks, createdGates, pushDelta } = makeStageBGraph();
    pushDelta(
      SyncDeltaOp.DAG_UPDATED,
      "",
      toBinary(
        DagSnapshotSchema,
        create(DagSnapshotSchema, {
          projectId: "proj-1",
          revision: 3n,
          gates: [
            {
              id: "gate-1",
              projectId: "proj-1",
              title: "Release Gate",
              prompt: "Check smoke tests",
              resolved: false,
              approved: false,
            },
          ],
          tasks: [
            {
              id: "task-1",
              projectId: "proj-1",
              title: "Build core",
              prompt: "Compile binaries",
              sessionId: "sess-wt-1",
              toolId: "codex",
              useWorktree: true,
              status: DagTaskStatus.COMPLETED,
              baseCommit: "abc1234",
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

    fireEvent.change(view.getByTestId("solir-dag-gate-title-input"), {
      target: { value: "Security Audit Gate" },
    });
    fireEvent.change(view.getByTestId("solir-dag-gate-prompt-input"), {
      target: { value: "Verify zero CJK and formal proofs" },
    });
    fireEvent.click(view.getByTestId("solir-dag-gate-create-submit"));

    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.ORCHESTRATION_GATE_CREATE);
      expect(view.getByTestId("solir-dag-gate-gate-new-1")).toBeTruthy();
    });
    expect(createdGates[0]?.title).toBe("Security Audit Gate");
    expect(createdGates[0]?.prompt).toBe("Verify zero CJK and formal proofs");

    fireEvent.change(view.getByLabelText("Task title (e.g. Harden auth tests)"), {
      target: { value: "Run E2E suite" },
    });
    fireEvent.change(view.getByLabelText("Describe what this task should accomplish..."), {
      target: { value: "Execute smoke suite" },
    });
    fireEvent.click(view.getByTestId("solir-dag-dep-option-task-1"));
    fireEvent.keyDown(view.getByTestId("solir-dag-gate-select"), { key: "ArrowDown" });
    fireEvent.keyDown(await view.findByTestId("gate-choice-gate-new-1"), { key: "Enter" });
    const worktreeSwitch = view.getByTestId("solir-dag-worktree-toggle");
    expect(worktreeSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(worktreeSwitch);
    expect(worktreeSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(view.getByText("Start Task"));

    await waitFor(() => {
      expect(dispatchedTasks).toHaveLength(1);
    });
    expect(dispatchedTasks[0]?.dependsOn).toEqual(["task-1"]);
    expect(dispatchedTasks[0]?.gateId).toBe("gate-new-1");
    expect(dispatchedTasks[0]?.useWorktree).toBe(false);

    fireEvent.click(view.getByTestId("solir-dag-session-jump-task-1"));
    await waitFor(() => {
      expect(graph.getState().activeSessionId).toBe("sess-wt-1");
    });
  });

  it("uses exact usage.costUsd when reported and falls back to provider rates when costUsd is 0", () => {
    const { graph, pushDelta } = makeStageBGraph();
    pushDelta(
      SyncDeltaOp.USAGE_UPDATED,
      "sess-exact",
      toBinary(
        ContextUsageSchema,
        create(ContextUsageSchema, {
          cli: "claude",
          model: "claude-sonnet-4-6",
          inputTokens: 100_000n,
          cachedTokens: 0n,
          cacheWriteTokens: 25_000n,
          outputTokens: 10_000n,
          totalTokens: 135_000n,
          contextWindow: 200_000n,
          costUsd: 1.23,
          source: "reported",
        })
      )
    );
    pushDelta(
      SyncDeltaOp.USAGE_UPDATED,
      "sess-heuristic",
      toBinary(
        ContextUsageSchema,
        create(ContextUsageSchema, {
          cli: "codex",
          model: "gpt-5.3-codex",
          inputTokens: 1_000_000n,
          cachedTokens: 0n,
          cacheWriteTokens: 0n,
          outputTokens: 0n,
          totalTokens: 1_000_000n,
          contextWindow: 400_000n,
          costUsd: 0,
          source: "reported",
        })
      )
    );

    const view = render(
      <StaveProvider graph={graph}>
        <AuditTelemetrySettingsSection />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-telemetry-provider-claude").textContent).toContain("$1.23");
    expect(view.getByTestId("solir-telemetry-provider-codex").textContent).toContain("$2.50");
  });
});
