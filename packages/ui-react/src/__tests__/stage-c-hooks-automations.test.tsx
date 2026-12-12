import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  AutomationRunHistoryRequestSchema,
  AutomationRunHistoryResponseSchema,
  AutomationSchema,
  ClefOp,
  FRAME_KIND,
  HookEventKind,
  HookTrustStatus,
  HooksListResponseSchema,
  HooksTestRequestSchema,
  HooksTestResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  TrustEntryKind,
  TrustEntryStatus,
  TrustLedgerEntrySchema,
  TrustLedgerSetRequestSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type Automation,
  type TrustLedgerSetRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { AutomationEditorDialog } from "../components/dialogs/AutomationEditorDialog";
import { SettingsPage } from "../components/settings/SettingsPage";
import { AutomationSubView } from "../components/workspace/AutomationSubView";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

interface HookMockState {
  statusById: Record<string, HookTrustStatus>;
  empty: boolean;
}

function buildHooksListResponse(state: HookMockState): Uint8Array {
  if (state.empty) {
    return toBinary(
      HooksListResponseSchema,
      create(HooksListResponseSchema, { configPath: "/repo/solir.yaml", hooks: [] })
    );
  }
  return toBinary(
    HooksListResponseSchema,
    create(HooksListResponseSchema, {
      configPath: "/repo/solir.yaml",
      hooks: [
        {
          id: "hook-managed",
          name: "Builtin Policy Guard",
          event: HookEventKind.PRE_MODEL_REQUEST,
          command: "solir-guard",
          args: ["--strict"],
          sourcePath: "builtin://solir",
          contentSha256: "111122223333444455556666",
          trustStatus: HookTrustStatus.MANAGED,
          enabled: true,
          timeoutMs: 3000,
        },
        {
          id: "hook-trusted",
          name: "Pre-Tool Format Check",
          event: HookEventKind.PRE_TOOL_USE,
          command: "sh",
          args: ["-c", "pnpm fmt:check"],
          matcher: "Bash",
          sourcePath: "solir.yaml",
          contentSha256: "aaaa1111bbbb2222cccc3333",
          trustStatus: state.statusById["hook-trusted"] ?? HookTrustStatus.TRUSTED,
          enabled: true,
          timeoutMs: 5000,
        },
        {
          id: "hook-untrusted",
          name: "Imported Session Script",
          event: HookEventKind.SESSION_START,
          command: "./scripts/bootstrap.sh",
          args: ["--check"],
          sourcePath: ".claude/settings.json",
          contentSha256: "deadbeef1234567890abcdef",
          trustStatus: state.statusById["hook-untrusted"] ?? HookTrustStatus.UNTRUSTED,
          enabled: true,
          timeoutMs: 4000,
        },
        {
          id: "hook-modified",
          name: "Changed Post-Tool Hook",
          event: HookEventKind.POST_TOOL_USE,
          command: "./scripts/audit.sh",
          args: [],
          sourcePath: "solir.yaml",
          contentSha256: "fedcba987654321001234567",
          trustStatus: state.statusById["hook-modified"] ?? HookTrustStatus.MODIFIED,
          enabled: true,
          timeoutMs: 4000,
        },
      ],
    })
  );
}

function buildHookTestResponse(payload: Uint8Array, state: HookMockState): Uint8Array {
  const input = fromBinary(HooksTestRequestSchema, payload);
  const status = state.statusById[input.hookId];
  if (status === HookTrustStatus.UNTRUSTED || status === HookTrustStatus.MODIFIED) {
    return toBinary(
      HooksTestResponseSchema,
      create(HooksTestResponseSchema, {
        hookId: input.hookId,
        executed: false,
        blockedUntrusted: true,
        exitCode: 0,
        stdout: "",
        stderr: "blocked: hash missing from trust ledger",
        durationMs: 2n,
      })
    );
  }
  return toBinary(
    HooksTestResponseSchema,
    create(HooksTestResponseSchema, {
      hookId: input.hookId,
      executed: true,
      blockedUntrusted: false,
      exitCode: 0,
      stdout: "format ok",
      stderr: "",
      durationMs: 18n,
    })
  );
}

function buildTrustSetResponse(
  payload: Uint8Array,
  state: HookMockState,
  trustRequests: TrustLedgerSetRequest[]
): Uint8Array {
  const input = fromBinary(TrustLedgerSetRequestSchema, payload);
  trustRequests.push(input);
  let nextHookStatus = HookTrustStatus.UNTRUSTED;
  let nextEntryStatus = TrustEntryStatus.REVOKED;
  if (input.trusted) {
    nextHookStatus = HookTrustStatus.TRUSTED;
    nextEntryStatus = TrustEntryStatus.TRUSTED;
  }
  state.statusById[input.id] = nextHookStatus;
  return toBinary(
    TrustLedgerEntrySchema,
    create(TrustLedgerEntrySchema, {
      id: input.id,
      kind: input.kind,
      subjectPath: input.subjectPath,
      contentSha256: input.contentSha256,
      trustedSha256: input.contentSha256,
      status: nextEntryStatus,
      capabilities: [...input.capabilities],
      updatedAt: "2026-12-13T00:00:00Z",
    })
  );
}

function buildAutomationUpsertResponse(payload: Uint8Array, upserts: Automation[]): Uint8Array {
  const input = fromBinary(AutomationSchema, payload);
  upserts.push(input);
  return toBinary(
    AutomationSchema,
    create(AutomationSchema, {
      id: input.id || "auto-git-1",
      name: input.name,
      projectId: input.projectId,
      toolId: input.toolId || "claude",
      prompt: input.prompt,
      schedule: input.schedule || "manual",
      enabled: input.enabled,
      triggerKind: input.triggerKind,
      precheckCmd: input.precheckCmd,
      maxConcurrency: input.maxConcurrency,
      wakeSettleSec: input.wakeSettleSec,
      triggerFilter: input.triggerFilter,
    })
  );
}

function buildRunHistoryResponse(
  payload: Uint8Array,
  historyRequests: Array<{ readonly automationId: string; readonly limit: number }>
): Uint8Array {
  const input = fromBinary(AutomationRunHistoryRequestSchema, payload);
  historyRequests.push({ automationId: input.automationId, limit: input.limit });
  return toBinary(
    AutomationRunHistoryResponseSchema,
    create(AutomationRunHistoryResponseSchema, {
      wakeSettleUntilUnixMs: 1765561200000n,
      activeRuns: 1,
      runs: [
        {
          runId: "run-skip-1",
          automationId: input.automationId || "auto-git-1",
          triggerKind: "git",
          status: "skipped_precheck",
          precheckExitCode: 1,
          precheckOutput: "clean working tree (0 tokens spent)",
          startedAt: "2026-12-12T17:20:00Z",
        },
        {
          runId: "run-ok-2",
          automationId: input.automationId || "auto-git-1",
          sessionId: "sess-run-2",
          triggerKind: "git",
          status: "dispatched",
          precheckExitCode: 0,
          precheckOutput: "M packages/ui-react/src/App.tsx",
          startedAt: "2026-12-12T17:25:00Z",
        },
        {
          runId: "run-wake-3",
          automationId: input.automationId || "auto-git-1",
          triggerKind: "cron",
          status: "deferred_wake_settle",
          precheckExitCode: 0,
          startedAt: "2026-12-12T17:26:00Z",
        },
        {
          runId: "run-conc-4",
          automationId: input.automationId || "auto-git-1",
          triggerKind: "file",
          status: "deferred_concurrency",
          precheckExitCode: 0,
          startedAt: "2026-12-12T17:27:00Z",
        },
        {
          runId: "run-fail-5",
          automationId: input.automationId || "auto-git-1",
          triggerKind: "im",
          status: "failed",
          precheckExitCode: 2,
          precheckOutput: "precheck command timed out",
          startedAt: "2026-12-12T17:28:00Z",
        },
      ],
    })
  );
}

function makeStageCGraph(opts?: { readonly emptyHooks?: boolean }) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const trustRequests: TrustLedgerSetRequest[] = [];
  const upserts: Automation[] = [];
  const historyRequests: Array<{ readonly automationId: string; readonly limit: number }> = [];
  const hookState: HookMockState = {
    empty: Boolean(opts?.emptyHooks),
    statusById: {
      "hook-trusted": HookTrustStatus.TRUSTED,
      "hook-untrusted": HookTrustStatus.UNTRUSTED,
      "hook-modified": HookTrustStatus.MODIFIED,
    },
  };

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

  const handlers: Readonly<Record<number, (payload: Uint8Array) => Uint8Array>> = {
    [ClefOp.HOOKS_LIST]: () => buildHooksListResponse(hookState),
    [ClefOp.HOOKS_RELOAD]: () => buildHooksListResponse(hookState),
    [ClefOp.HOOKS_TEST]: (payload) => buildHookTestResponse(payload, hookState),
    [ClefOp.TRUST_LEDGER_SET]: (payload) =>
      buildTrustSetResponse(payload, hookState, trustRequests),
    [ClefOp.AUTOMATIONS_UPSERT]: (payload) => buildAutomationUpsertResponse(payload, upserts),
    [ClefOp.AUTOMATIONS_RUN_HISTORY]: (payload) =>
      buildRunHistoryResponse(payload, historyRequests),
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        const reply = handlers[req.op]?.(req.payload) ?? new Uint8Array();
        respond(req.reqId, reply);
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
  return { graph, sentOps, trustRequests, upserts, historyRequests };
}

describe("Stage C Lifecycle Hooks & Automations Studio UI", () => {
  it("switches SettingsPage to hooks tab, approves/revokes hashes, reloads, and renders dry-run test output", async () => {
    const { graph, sentOps, trustRequests } = makeStageCGraph();
    const view = render(
      <StaveProvider graph={graph}>
        <SettingsPage />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "Lifecycle Hooks" }));

    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.HOOKS_LIST);
      expect(view.getByTestId("solir-hooks-config-path").textContent).toBe("/repo/solir.yaml");
    });

    const managedCard = view.getByTestId("solir-hook-card-hook-managed");
    expect(within(managedCard).getByText("Managed")).toBeTruthy();
    expect(within(managedCard).getByText("preModelRequest")).toBeTruthy();
    expect(within(managedCard).getByText("solir-guard --strict")).toBeTruthy();
    expect(within(managedCard).queryByRole("button", { name: "Approve Hash" })).toBeNull();
    expect(within(managedCard).queryByRole("button", { name: "Revoke" })).toBeNull();

    const untrustedCard = view.getByTestId("solir-hook-card-hook-untrusted");
    expect(within(untrustedCard).getByText("Untrusted")).toBeTruthy();
    expect(within(untrustedCard).getByText("deadbeef1234")).toBeTruthy();

    const modifiedCard = view.getByTestId("solir-hook-card-hook-modified");
    expect(within(modifiedCard).getByText("Hash Modified")).toBeTruthy();

    fireEvent.click(within(untrustedCard).getByRole("button", { name: "Dry-Run Test" }));
    await waitFor(() => {
      expect(
        within(untrustedCard).getByText("Execution blocked by SHA-256 Trust Ledger.")
      ).toBeTruthy();
    });

    const trustedCard = view.getByTestId("solir-hook-card-hook-trusted");
    expect(within(trustedCard).getByText("Trusted")).toBeTruthy();
    fireEvent.click(within(trustedCard).getByRole("button", { name: "Dry-Run Test" }));
    await waitFor(() => {
      expect(within(trustedCard).getByText("Exit 0")).toBeTruthy();
      expect(within(trustedCard).getByText("format ok")).toBeTruthy();
    });

    fireEvent.click(within(untrustedCard).getByRole("button", { name: "Approve Hash" }));
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.TRUST_LEDGER_SET);
      expect(within(untrustedCard).getByText("Trusted")).toBeTruthy();
    });
    expect(trustRequests[0]).toMatchObject({
      id: "hook-untrusted",
      kind: TrustEntryKind.LIFECYCLE_HOOK,
      subjectPath: ".claude/settings.json",
      contentSha256: "deadbeef1234567890abcdef",
      trusted: true,
    });

    fireEvent.click(within(trustedCard).getByRole("button", { name: "Revoke" }));
    await waitFor(() => {
      expect(trustRequests.length).toBe(2);
      expect(within(trustedCard).getByText("Untrusted")).toBeTruthy();
    });
    expect(trustRequests[1]?.trusted).toBe(false);

    fireEvent.click(view.getByRole("button", { name: "Reload solir.yaml" }));
    await waitFor(() => {
      expect(sentOps).toContain(ClefOp.HOOKS_RELOAD);
    });
  });

  it("renders empty state when no lifecycle hooks are discovered", async () => {
    const { graph } = makeStageCGraph({ emptyHooks: true });
    const view = render(
      <StaveProvider graph={graph}>
        <SettingsPage />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "Lifecycle Hooks" }));
    await waitFor(() => {
      expect(view.getByText("No hooks discovered in solir.yaml or imported configs.")).toBeTruthy();
    });
  });

  it("configures trigger, precheck, concurrency, wakeSettle in editor and renders run history drawer with skipped_precheck", async () => {
    const { graph, upserts, historyRequests } = makeStageCGraph();
    const view = render(
      <StaveProvider graph={graph}>
        <AutomationSubView />
        <AutomationEditorDialog />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "New Automation" }));
    const dialog = await view.findByRole("dialog");

    expect(within(dialog).getByRole("button", { name: "Manual" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Cron Schedule" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "One-Shot" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Git Event" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "File Watch" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "IM Message" })).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Git Precheck Auditor" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Git Event" }));
    fireEvent.change(within(dialog).getByLabelText("Shell Precheck (Zero-Token Gate)"), {
      target: { value: "git status --porcelain | grep -q ." },
    });
    fireEvent.change(within(dialog).getByLabelText("Max Concurrency"), {
      target: { value: "3" },
    });
    fireEvent.change(within(dialog).getByLabelText("Wake Settle (sec)"), {
      target: { value: "45" },
    });
    fireEvent.change(within(dialog).getByLabelText("Prompt"), {
      target: { value: "Review changed files for regressions" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create Automation" }));

    const card = await view.findByTestId("solir-automation-card-auto-git-1");
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      name: "Git Precheck Auditor",
      triggerKind: "git",
      precheckCmd: "git status --porcelain | grep -q .",
      maxConcurrency: 3,
      wakeSettleSec: 45,
    });

    expect(within(card).getByText("Git Event")).toBeTruthy();
    expect(within(card).getByText("Precheck")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "History" }));

    const drawer = await view.findByTestId("solir-automation-history-drawer");
    await waitFor(() => {
      expect(historyRequests).toEqual([{ automationId: "auto-git-1", limit: 20 }]);
      expect(view.getByTestId("solir-automation-wake-settling").textContent).toBe(
        "Wake settle gate active"
      );
    });

    expect(within(drawer).getByText("Run History")).toBeTruthy();
    const skippedRow = within(drawer).getByTestId("solir-automation-run-run-skip-1");
    expect(within(skippedRow).getByText("Skipped (Precheck)")).toBeTruthy();
    expect(within(skippedRow).getByText("Precheck · 1")).toBeTruthy();
    expect(within(skippedRow).getByText("clean working tree (0 tokens spent)")).toBeTruthy();
    expect(within(skippedRow).getByText("2026-12-12T17:20:00Z")).toBeTruthy();

    expect(within(drawer).getByText("Dispatched")).toBeTruthy();
    expect(within(drawer).getByText("Deferred (Wake)")).toBeTruthy();
    expect(within(drawer).getByText("Deferred (Limit)")).toBeTruthy();
    expect(within(drawer).getByText("Failed")).toBeTruthy();
  });
});
