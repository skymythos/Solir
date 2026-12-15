import { describe, expect, it } from "vitest";
import {
  AutomationRunHistoryRequestSchema,
  AutomationRunHistoryResponseSchema,
  AutomationRunRecordSchema,
  AutomationSchema,
  BootstrapResponseSchema,
  ClefOp,
  ConfigImportApplyRequestSchema,
  ConfigImportApplyResponseSchema,
  ConfigImportPreviewRequestSchema,
  ConfigImportPreviewResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  HookEventKind,
  HooksListRequestSchema,
  HooksListResponseSchema,
  HooksReloadRequestSchema,
  HooksTestRequestSchema,
  HooksTestResponseSchema,
  HookTrustStatus,
  ImChannelDeleteRequestSchema,
  ImChannelDeleteResponseSchema,
  ImChannelEntrySchema,
  ImChannelsListResponseSchema,
  ImChannelToggleRequestSchema,
  ImChannelUpsertRequestSchema,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksResponseSchema,
  PluginActionResponseSchema,
  PluginConnectionState,
  PluginEntrySchema,
  PluginInstallRequestSchema,
  PluginRemoveRequestSchema,
  PluginRemoveResponseSchema,
  PluginRunActionRequestSchema,
  PluginRunActionResponseSchema,
  PluginsListResponseSchema,
  PluginTestConnectionResponseSchema,
  PluginToggleRequestSchema,
  PluginUpdateRequestSchema,
  ProjectDiffResponseSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  StatusCode,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  UpdaterCheckRequestSchema,
  UpdaterStageRequestSchema,
  UpdaterStageResponseSchema,
  UpdaterStatusResponseSchema,
  type ImChannelEntry,
  type RpcRequest,
  type SyncHello,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  createObjectGraph,
  imChannelSecretKey,
  parseExternalAppIntent,
  parseIntentAtBoundary,
} from "./index";

type RpcResponder = (req: RpcRequest) => Uint8Array | null;

function resolveImConnState(enabled: boolean): string {
  if (enabled) return "connected";
  return "disabled";
}

function buildToggledImEntry(
  prev: ImChannelEntry | undefined,
  id: string,
  enabled: boolean
): ImChannelEntry {
  const connectionState = resolveImConnState(enabled);
  if (!prev) return create(ImChannelEntrySchema, { id, enabled, connectionState });
  return create(ImChannelEntrySchema, { ...prev, id, enabled, connectionState });
}

function createExtensibilityTestHarness(customHandler?: RpcResponder) {
  const storageMap = new Map<string, string>();
  const cacheMap = new Map<string, ArrayBuffer>();
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  const sentHellos: SyncHello[] = [];

  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId,
        ok: true,
        payload,
      })
    );
  };

  const replyErr = (reqId: string, detail: string) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId,
        ok: false,
        error: {
          code: StatusCode.PERMISSION_DENIED,
          reason: "PLUGIN_ACTION_DENIED",
          detail,
        },
      })
    );
  };

  const emitSyncDelta = (
    op: SyncDeltaOp,
    payload: Uint8Array,
    opts?: { readonly topic?: SyncTopic; readonly seq?: bigint }
  ) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: opts?.topic ?? SyncTopic.EXTENSIBILITY,
        epoch: 1n,
        seq: opts?.seq ?? 0n,
        op,
        sessionId: "",
        payload,
      })
    );
  };

  const emitReplayComplete = (topic: SyncTopic, lastSeq: bigint) => {
    const payload = toBinary(
      ReplayCompletePayloadSchema,
      create(ReplayCompletePayloadSchema, { topic, epoch: 1n, lastSeq, replayedCount: 0 })
    );
    emitSyncDelta(SyncDeltaOp.REPLAY_COMPLETE, payload, { topic, seq: lastSeq });
  };

  const defaultRpcHandlers: Readonly<Record<number, RpcResponder>> = {
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          sessions: [{ id: "sess-1", title: "Main", projectId: "proj-1", toolId: "claude" }],
          projects: [
            {
              id: "proj-1",
              name: "Solir",
              dir: "/tmp/solir",
              branch: "main",
              coordinatorTool: "claude",
              isGitRepo: true,
              mainSessionId: "sess-1",
            },
          ],
        })
      ),
    [ClefOp.SESSION_LOAD_BLOCKS]: () =>
      toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, { blocks: [], hasMore: false })
      ),
    [ClefOp.PROJECT_DIFF]: () =>
      toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_FILES]: () =>
      toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_THREADS]: () =>
      toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, { threads: [] })),
  };

  const respondToRpc = (req: RpcRequest) => {
    const customPayload = customHandler?.(req) ?? null;
    if (customPayload !== null) {
      if (customPayload.byteLength === 0 && req.op === ClefOp.PLUGINS_RUN_ACTION) {
        replyErr(req.reqId, "worker sandbox denied action");
        return;
      }
      replyOk(req.reqId, customPayload);
      return;
    }
    const fallback = defaultRpcHandlers[req.op]?.(req) ?? null;
    if (fallback !== null) {
      replyOk(req.reqId, fallback);
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          sentHellos.push(decodeProtoFrame(SyncHelloSchema, f));
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentRequests.push(req);
        respondToRpc(req);
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };

  const deletedSecrets: string[] = [];
  const native: NativeModules = {
    cache: {
      async get(h) {
        return cacheMap.get(h) ?? null;
      },
      async put(h, b) {
        cacheMap.set(h, b);
      },
      async evict(h) {
        cacheMap.delete(h);
      },
    },
    storage: {
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => {
        storageMap.set(k, v);
      },
      remove: (k) => {
        storageMap.delete(k);
      },
    },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret(key: string) {
        deletedSecrets.push(key);
      },
    },
    trust: {
      async publicKey() {
        return "22".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "22".repeat(32),
          signatureHex: "cd".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return {
    native,
    capabilities,
    sentRequests,
    sentHellos,
    deletedSecrets,
    emitSyncDelta,
    emitReplayComplete,
  };
}

describe("Stage C Extensibility: Hooks, Automation Runs, Plugins & Config Import", () => {
  it("validates L0 external extensibility intents and rejects malformed inputs", () => {
    expect(parseExternalAppIntent({ kind: "nav.setSettingsSection", section: "hooks" })).toEqual({
      kind: "nav.setSettingsSection",
      section: "hooks",
    });
    expect(
      parseExternalAppIntent({
        kind: "automation.upsert",
        name: "Git Lint",
        prompt: "Run checks",
        triggerKind: "git",
        precheckCmd: "git status --porcelain",
        maxConcurrency: 2,
        wakeSettleSec: 45,
        triggerFilter: "push:main",
      })
    ).toEqual({
      kind: "automation.upsert",
      id: undefined,
      name: "Git Lint",
      projectId: undefined,
      toolId: undefined,
      prompt: "Run checks",
      schedule: undefined,
      enabled: undefined,
      triggerKind: "git",
      precheckCmd: "git status --porcelain",
      maxConcurrency: 2,
      wakeSettleSec: 45,
      triggerFilter: "push:main",
    });
    expect(parseExternalAppIntent({ kind: "hooks.refresh", projectId: "proj-1" })).toEqual({
      kind: "hooks.refresh",
      projectId: "proj-1",
    });
    expect(parseExternalAppIntent({ kind: "hooks.reload" })).toEqual({
      kind: "hooks.reload",
      projectId: undefined,
    });
    expect(
      parseExternalAppIntent({
        kind: "hooks.test",
        hookId: "hook-1",
        projectId: "proj-1",
        sampleInputJson: '{"tool":"bash"}',
      })
    ).toEqual({
      kind: "hooks.test",
      hookId: "hook-1",
      projectId: "proj-1",
      sampleInputJson: '{"tool":"bash"}',
    });
    expect(
      parseExternalAppIntent({
        kind: "automation.refreshHistory",
        automationId: "auto-1",
        limit: 25,
      })
    ).toEqual({
      kind: "automation.refreshHistory",
      automationId: "auto-1",
      limit: 25,
    });
    expect(parseExternalAppIntent({ kind: "plugins.refresh" })).toEqual({
      kind: "plugins.refresh",
    });
    expect(
      parseExternalAppIntent({
        kind: "plugins.install",
        pluginId: "plug-a",
        consentFingerprint: "sha256:abc",
        ed25519SigHex: "aa",
        mlDsa87SigHex: "bb",
      })
    ).toEqual({
      kind: "plugins.install",
      pluginId: "plug-a",
      consentFingerprint: "sha256:abc",
      manifestJson: undefined,
      ed25519SigHex: "aa",
      mlDsa87SigHex: "bb",
      ed25519PubHex: undefined,
      mlDsa87PubHex: undefined,
    });
    expect(
      parseExternalAppIntent({
        kind: "plugins.update",
        pluginId: "plug-a",
        consentFingerprint: "sha256:def",
        reconsentApproved: true,
      })
    ).toEqual({
      kind: "plugins.update",
      pluginId: "plug-a",
      consentFingerprint: "sha256:def",
      reconsentApproved: true,
      manifestJson: undefined,
      ed25519SigHex: undefined,
      mlDsa87SigHex: undefined,
      ed25519PubHex: undefined,
      mlDsa87PubHex: undefined,
    });
    expect(
      parseExternalAppIntent({ kind: "plugins.toggle", pluginId: "plug-a", enabled: false })
    ).toEqual({
      kind: "plugins.toggle",
      pluginId: "plug-a",
      enabled: false,
    });
    expect(parseExternalAppIntent({ kind: "plugins.remove", pluginId: "plug-a" })).toEqual({
      kind: "plugins.remove",
      pluginId: "plug-a",
    });
    expect(
      parseExternalAppIntent({
        kind: "plugins.runAction",
        pluginId: "plug-a",
        panelId: "panel-1",
        action: "refresh",
        projectId: "proj-1",
        payloadJson: '{"mode":"fast"}',
      })
    ).toEqual({
      kind: "plugins.runAction",
      pluginId: "plug-a",
      panelId: "panel-1",
      action: "refresh",
      projectId: "proj-1",
      payloadJson: '{"mode":"fast"}',
    });
    expect(
      parseExternalAppIntent({ kind: "configImport.preview", sources: ["claude", "codex"] })
    ).toEqual({
      kind: "configImport.preview",
      sources: ["claude", "codex"],
    });
    expect(
      parseExternalAppIntent({
        kind: "configImport.apply",
        candidateIds: ["cand-1", "cand-2"],
        targetProjectId: "proj-1",
      })
    ).toEqual({
      kind: "configImport.apply",
      candidateIds: ["cand-1", "cand-2"],
      targetProjectId: "proj-1",
    });

    expect(() =>
      parseExternalAppIntent({
        kind: "automation.upsert",
        name: "Bad",
        prompt: "Do",
        triggerKind: "webhook",
      })
    ).toThrow(/invalid field "triggerKind"/);
    expect(() =>
      parseExternalAppIntent({ kind: "automation.refreshHistory", limit: "10" })
    ).toThrow(/invalid field "limit"/);
    expect(() =>
      parseExternalAppIntent({
        kind: "plugins.update",
        pluginId: "plug-a",
        consentFingerprint: "fp",
        reconsentApproved: "yes",
      })
    ).toThrow(/invalid field "reconsentApproved"/);
    expect(() =>
      parseExternalAppIntent({ kind: "configImport.preview", sources: ["cursor"] })
    ).toThrow(/invalid field "sources"/);
    expect(() =>
      parseExternalAppIntent({ kind: "configImport.apply", candidateIds: "cand-1" })
    ).toThrow(/invalid field "candidateIds"/);
    expect(() =>
      parseExternalAppIntent({
        kind: "plugins.runAction",
        pluginId: "plug-a",
        panelId: "panel-1",
      })
    ).toThrow(/invalid field "action"/);
  });

  it("drops invalid extensibility intents at L0 boundary before issuing Clef RPCs", async () => {
    const env = createExtensibilityTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "hooks.test", hookId: "   " });
    await graph.dispatcher.dispatch({ kind: "automation.refreshHistory", limit: 0 });
    await graph.dispatcher.dispatch({ kind: "plugins.toggle", pluginId: "   ", enabled: true });
    await graph.dispatcher.dispatch({ kind: "plugins.remove", pluginId: "" });
    await graph.dispatcher.dispatch({
      kind: "plugins.runAction",
      pluginId: "plug-a",
      panelId: "panel-1",
      action: "   ",
    });
    await graph.dispatcher.dispatch({
      kind: "automation.upsert",
      name: "Bad Concurrency",
      prompt: "Run",
      maxConcurrency: -1,
    });
    expect(
      parseIntentAtBoundary({
        kind: "automation.upsert",
        name: "Bad Settle",
        prompt: "Run",
        wakeSettleSec: 1.5,
      }).ok
    ).toBe(false);
    expect(env.sentRequests).toHaveLength(0);

    await graph.dispatcher.dispatch({
      kind: "plugins.install",
      pluginId: "plug-1",
      consentFingerprint: "   ",
    });
    expect(graph.getState().toastMessage).toBe("Plugin ID and consent fingerprint are required");

    await graph.dispatcher.dispatch({
      kind: "plugins.update",
      pluginId: "   ",
      consentFingerprint: "sha256:123",
      reconsentApproved: true,
    });
    expect(graph.getState().toastMessage).toBe("Plugin ID and consent fingerprint are required");

    await graph.dispatcher.dispatch({
      kind: "configImport.apply",
      candidateIds: ["   "],
    });
    expect(graph.getState().toastMessage).toBe("Select at least one item to import");
    expect(env.sentRequests).toHaveLength(0);

    graph.dispose();
  });

  it("handles hooks refresh, reload, and test including blocked untrusted hook", async () => {
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.HOOKS_LIST]: (req) => {
        const input = fromBinary(HooksListRequestSchema, req.payload);
        return toBinary(
          HooksListResponseSchema,
          create(HooksListResponseSchema, {
            configPath: "/tmp/solir/.solir/hooks.json",
            hooks: [
              {
                id: "hook-trusted",
                name: "Format Check",
                event: HookEventKind.PRE_TOOL_USE,
                command: "sh",
                args: ["-c", "pnpm fmt:check"],
                matcher: "Bash",
                sourcePath: ".solir/hooks.json",
                contentSha256: "aaa111",
                trustStatus: HookTrustStatus.TRUSTED,
                enabled: true,
                timeoutMs: 5000,
                projectId: input.projectId,
              },
              {
                id: "hook-untrusted",
                name: "Unverified Script",
                event: HookEventKind.SESSION_START,
                command: "./scripts/untrusted.sh",
                args: [],
                sourcePath: ".solir/hooks.json",
                contentSha256: "bbb222",
                trustStatus: HookTrustStatus.UNTRUSTED,
                enabled: true,
                timeoutMs: 3000,
                projectId: input.projectId,
              },
            ],
          })
        );
      },
      [ClefOp.HOOKS_RELOAD]: (req) => {
        const input = fromBinary(HooksReloadRequestSchema, req.payload);
        return toBinary(
          HooksListResponseSchema,
          create(HooksListResponseSchema, {
            configPath: "/tmp/solir/.solir/hooks.json",
            hooks: [
              {
                id: "hook-trusted",
                name: "Format Check v2",
                event: HookEventKind.POST_TOOL_USE,
                command: "sh",
                args: ["-c", "pnpm lint:stave"],
                sourcePath: ".solir/hooks.json",
                contentSha256: "ccc333",
                trustStatus: HookTrustStatus.MANAGED,
                enabled: true,
                timeoutMs: 8000,
                projectId: input.projectId,
              },
            ],
          })
        );
      },
      [ClefOp.HOOKS_TEST]: (req) => {
        const input = fromBinary(HooksTestRequestSchema, req.payload);
        if (input.hookId === "hook-untrusted") {
          return toBinary(
            HooksTestResponseSchema,
            create(HooksTestResponseSchema, {
              hookId: input.hookId,
              executed: false,
              blockedUntrusted: true,
              exitCode: 0,
              stdout: "",
              stderr: "blocked: hook hash not trusted in ledger",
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
            stdout: "ok",
            stderr: "",
            durationMs: 42n,
          })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "hooks.refresh", projectId: "proj-1" });
    expect(graph.getState().extensibilityLoading).toBe(false);
    expect(graph.getState().hooksConfigPath).toBe("/tmp/solir/.solir/hooks.json");
    expect(graph.getState().hooks).toHaveLength(2);
    expect(graph.getState().hooks[0]).toMatchObject({
      id: "hook-trusted",
      event: "preToolUse",
      trustStatus: "trusted",
      matcher: "Bash",
    });
    expect(graph.getState().hooks[1]).toMatchObject({
      id: "hook-untrusted",
      event: "sessionStart",
      trustStatus: "untrusted",
    });

    await graph.dispatcher.dispatch({
      kind: "hooks.test",
      hookId: "hook-trusted",
      projectId: "proj-1",
      sampleInputJson: '{"tool":"Bash"}',
    });
    expect(graph.getState().hookTestResults["hook-trusted"]).toEqual({
      hookId: "hook-trusted",
      executed: true,
      blockedUntrusted: false,
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      durationMs: 42,
    });
    expect(graph.getState().toastMessage).toBe("Hook test passed");

    await graph.dispatcher.dispatch({
      kind: "hooks.test",
      hookId: "hook-untrusted",
      projectId: "proj-1",
    });
    expect(graph.getState().hookTestResults["hook-untrusted"]).toEqual({
      hookId: "hook-untrusted",
      executed: false,
      blockedUntrusted: true,
      exitCode: 0,
      stdout: "",
      stderr: "blocked: hook hash not trusted in ledger",
      durationMs: 2,
    });
    expect(graph.getState().toastMessage).toBe("Hook blocked: untrusted or modified");

    await graph.dispatcher.dispatch({ kind: "hooks.reload", projectId: "proj-1" });
    expect(graph.getState().hooks).toHaveLength(1);
    expect(graph.getState().hooks[0]?.name).toBe("Format Check v2");
    expect(graph.getState().hooks[0]?.trustStatus).toBe("managed");
    expect(graph.getState().toastMessage).toBe("Hooks reloaded");

    graph.dispose();
  });

  it("handles automation upsert trigger options and run history refresh", async () => {
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.AUTOMATIONS_UPSERT]: (req) => {
        const input = fromBinary(AutomationSchema, req.payload);
        return toBinary(
          AutomationSchema,
          create(AutomationSchema, {
            id: input.id || "auto-git-1",
            name: input.name,
            projectId: input.projectId,
            toolId: input.toolId,
            prompt: input.prompt,
            schedule: input.schedule,
            enabled: input.enabled,
            triggerKind: input.triggerKind,
            precheckCmd: input.precheckCmd,
            maxConcurrency: input.maxConcurrency,
            wakeSettleSec: input.wakeSettleSec,
            triggerFilter: input.triggerFilter,
          })
        );
      },
      [ClefOp.AUTOMATIONS_RUN_HISTORY]: (req) => {
        const input = fromBinary(AutomationRunHistoryRequestSchema, req.payload);
        return toBinary(
          AutomationRunHistoryResponseSchema,
          create(AutomationRunHistoryResponseSchema, {
            wakeSettleUntilUnixMs: 1765561200000n,
            activeRuns: 2,
            runs: [
              {
                runId: "run-2",
                automationId: input.automationId || "auto-git-1",
                sessionId: "sess-run-2",
                triggerKind: "git",
                status: "dispatched",
                precheckExitCode: 0,
                precheckOutput: "dirty changes found",
                startedAt: "2026-12-12T17:30:00Z",
                finishedAt: "2026-12-12T17:31:00Z",
              },
              {
                runId: "run-1",
                automationId: input.automationId || "auto-git-1",
                triggerKind: "git",
                status: "skipped_precheck",
                precheckExitCode: 1,
                precheckOutput: "clean working tree",
                startedAt: "2026-12-12T17:20:00Z",
              },
            ],
          })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "automation.upsert",
      name: "Git Watcher",
      projectId: "proj-1",
      toolId: "codex",
      prompt: "Audit changed files",
      schedule: "on-change",
      enabled: true,
      triggerKind: "git",
      precheckCmd: "git diff --quiet || exit 0",
      maxConcurrency: 3,
      wakeSettleSec: 60,
      triggerFilter: "branch:main",
    });

    const upsertReq = env.sentRequests.find((r) => r.op === ClefOp.AUTOMATIONS_UPSERT);
    expect(upsertReq).toBeDefined();
    const decodedUpsert = fromBinary(AutomationSchema, upsertReq!.payload);
    expect(decodedUpsert.triggerKind).toBe("git");
    expect(decodedUpsert.precheckCmd).toBe("git diff --quiet || exit 0");
    expect(decodedUpsert.maxConcurrency).toBe(3);
    expect(decodedUpsert.wakeSettleSec).toBe(60);
    expect(decodedUpsert.triggerFilter).toBe("branch:main");

    expect(graph.getState().automations[0]).toMatchObject({
      id: "auto-git-1",
      triggerKind: "git",
      precheckCmd: "git diff --quiet || exit 0",
      maxConcurrency: 3,
      wakeSettleSec: 60,
      triggerFilter: "branch:main",
    });

    await graph.dispatcher.dispatch({
      kind: "automation.refreshHistory",
      automationId: "auto-git-1",
      limit: 20,
    });
    expect(graph.getState().automationWakeSettleUntilMs).toBe(1765561200000);
    expect(graph.getState().automationActiveRuns).toBe(2);
    const history = graph.getState().automationRunHistory["auto-git-1"];
    expect(history?.runs).toHaveLength(2);
    expect(history?.runs[0]).toMatchObject({
      runId: "run-2",
      triggerKind: "git",
      status: "dispatched",
      precheckExitCode: 0,
    });
    expect(history?.runs[1]?.status).toBe("skipped_precheck");

    graph.dispose();
  });

  it("handles plugins list, install, update with reconsent, toggle, and remove", async () => {
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.PLUGINS_LIST]: () =>
        toBinary(
          PluginsListResponseSchema,
          create(PluginsListResponseSchema, {
            plugins: [
              {
                id: "plug-metrics",
                name: "Metrics",
                version: "1.0.0",
                description: "Build metrics card",
                author: "Solir",
                installed: false,
                enabled: false,
                signatureVerified: true,
                signatureScheme: "Ed25519+ML-DSA-87",
                permissionFingerprint: "fp-v1",
                capabilities: ["read_workspace"],
                pendingUpdateVersion: "",
                pendingCapabilities: [],
                updateGrowsAccess: false,
                panels: [
                  {
                    id: "panel-1",
                    title: "Metrics",
                    slot: "workbench_tab",
                    summary: "Live metrics",
                    a2uiSurfaceJson: '{"type":"surface"}',
                    actions: ["refresh"],
                  },
                ],
              },
            ],
          })
        ),
      [ClefOp.PLUGINS_INSTALL]: (req) => {
        const input = fromBinary(PluginInstallRequestSchema, req.payload);
        return toBinary(
          PluginEntrySchema,
          create(PluginEntrySchema, {
            id: input.pluginId,
            name: "Metrics",
            version: "1.0.0",
            description: "Build metrics card",
            author: "Solir",
            installed: true,
            enabled: true,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: input.consentFingerprint,
            capabilities: ["read_workspace"],
            pendingUpdateVersion: "1.1.0",
            pendingCapabilities: ["read_workspace", "network_egress"],
            updateGrowsAccess: true,
            installedAt: "2026-12-12T17:40:00Z",
          })
        );
      },
      [ClefOp.PLUGINS_UPDATE]: (req) => {
        const input = fromBinary(PluginUpdateRequestSchema, req.payload);
        return toBinary(
          PluginEntrySchema,
          create(PluginEntrySchema, {
            id: input.pluginId,
            name: "Metrics",
            version: "1.1.0",
            description: "Build metrics card",
            author: "Solir",
            installed: true,
            enabled: true,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: input.consentFingerprint,
            capabilities: ["read_workspace", "network_egress"],
            updateGrowsAccess: false,
          })
        );
      },
      [ClefOp.PLUGINS_TOGGLE]: (req) => {
        const input = fromBinary(PluginToggleRequestSchema, req.payload);
        return toBinary(
          PluginEntrySchema,
          create(PluginEntrySchema, {
            id: input.pluginId,
            name: "Metrics",
            version: "1.1.0",
            installed: true,
            enabled: input.enabled,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: "fp-v2",
            capabilities: ["read_workspace", "network_egress"],
          })
        );
      },
      [ClefOp.PLUGINS_REMOVE]: (req) => {
        const input = fromBinary(PluginRemoveRequestSchema, req.payload);
        return toBinary(
          PluginRemoveResponseSchema,
          create(PluginRemoveResponseSchema, {
            pluginId: input.pluginId,
            removed: true,
          })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "plugins.refresh" });
    expect(graph.getState().plugins).toHaveLength(1);
    expect(graph.getState().plugins[0]?.panels[0]).toMatchObject({
      id: "panel-1",
      slot: "workbench_tab",
      actions: ["refresh"],
    });

    await graph.dispatcher.dispatch({
      kind: "plugins.install",
      pluginId: "plug-metrics",
      consentFingerprint: "fp-v1",
      manifestJson: '{"id":"plug-metrics"}',
      ed25519SigHex: "aa11",
      mlDsa87SigHex: "bb22",
      ed25519PubHex: "cc33",
      mlDsa87PubHex: "dd44",
    });
    const installReq = env.sentRequests.find((r) => r.op === ClefOp.PLUGINS_INSTALL);
    const decodedInstall = fromBinary(PluginInstallRequestSchema, installReq!.payload);
    expect(decodedInstall.consentFingerprint).toBe("fp-v1");
    expect(decodedInstall.mlDsa87SigHex).toBe("bb22");
    expect(graph.getState().plugins[0]).toMatchObject({
      id: "plug-metrics",
      installed: true,
      enabled: true,
      updateGrowsAccess: true,
      pendingUpdateVersion: "1.1.0",
    });

    await graph.dispatcher.dispatch({
      kind: "plugins.update",
      pluginId: "plug-metrics",
      consentFingerprint: "fp-v2",
      reconsentApproved: true,
    });
    const updateReq = env.sentRequests.find((r) => r.op === ClefOp.PLUGINS_UPDATE);
    const decodedUpdate = fromBinary(PluginUpdateRequestSchema, updateReq!.payload);
    expect(decodedUpdate.reconsentApproved).toBe(true);
    expect(decodedUpdate.consentFingerprint).toBe("fp-v2");
    expect(graph.getState().plugins[0]).toMatchObject({
      version: "1.1.0",
      updateGrowsAccess: false,
      capabilities: ["read_workspace", "network_egress"],
    });

    await graph.dispatcher.dispatch({
      kind: "plugins.toggle",
      pluginId: "plug-metrics",
      enabled: false,
    });
    expect(graph.getState().plugins[0]?.enabled).toBe(false);
    expect(graph.getState().toastMessage).toBe('Disabled plugin "Metrics"');

    await graph.dispatcher.dispatch({
      kind: "plugins.remove",
      pluginId: "plug-metrics",
    });
    expect(graph.getState().plugins).toEqual([]);
    expect(graph.getState().toastMessage).toBe("Plugin removed");

    graph.dispose();
  });

  it("handles config import preview and apply", async () => {
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.CONFIG_IMPORT_PREVIEW]: (req) => {
        const input = fromBinary(ConfigImportPreviewRequestSchema, req.payload);
        expect(input.sources).toEqual(["claude", "codex"]);
        return toBinary(
          ConfigImportPreviewResponseSchema,
          create(ConfigImportPreviewResponseSchema, {
            discoveryGranted: true,
            candidates: [
              {
                id: "cand-agents",
                source: "claude",
                category: "agents_md",
                name: "CLAUDE.md",
                sourcePath: "/Users/dev/.claude/CLAUDE.md",
                preview: "# Rules",
                contentSha256: "111",
                alreadyImported: false,
                requiresTrustApproval: false,
              },
              {
                id: "cand-hook",
                source: "codex",
                category: "hook",
                name: "pre-commit",
                sourcePath: "/Users/dev/.codex/hooks/pre.sh",
                preview: "echo ok",
                contentSha256: "222",
                alreadyImported: false,
                requiresTrustApproval: true,
              },
            ],
          })
        );
      },
      [ClefOp.CONFIG_IMPORT_APPLY]: (req) => {
        const input = fromBinary(ConfigImportApplyRequestSchema, req.payload);
        expect(input.candidateIds).toEqual(["cand-agents", "cand-hook"]);
        expect(input.targetProjectId).toBe("proj-1");
        return toBinary(
          ConfigImportApplyResponseSchema,
          create(ConfigImportApplyResponseSchema, {
            importedCount: 1,
            skippedCount: 1,
            importedIds: ["cand-agents"],
            warnings: ["cand-hook requires trust approval"],
          })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "configImport.preview",
      sources: ["claude", "codex", "claude"],
    });
    expect(graph.getState().configImportPreview).toMatchObject({
      discoveryGranted: true,
    });
    expect(graph.getState().configImportPreview?.candidates).toHaveLength(2);
    expect(graph.getState().configImportPreview?.candidates[1]).toMatchObject({
      id: "cand-hook",
      source: "codex",
      category: "hook",
      requiresTrustApproval: true,
    });

    await graph.dispatcher.dispatch({
      kind: "configImport.apply",
      candidateIds: ["cand-agents", "cand-hook", "cand-agents"],
      targetProjectId: "proj-1",
    });
    expect(graph.getState().configImportLastApply).toEqual({
      importedCount: 1,
      skippedCount: 1,
      importedIds: ["cand-agents"],
      warnings: ["cand-hook requires trust approval"],
    });
    expect(graph.getState().configImportPreview?.candidates[0]?.alreadyImported).toBe(true);
    expect(graph.getState().configImportPreview?.candidates[1]?.alreadyImported).toBe(false);
    expect(graph.getState().toastMessage).toBe("Imported 1 configuration item(s)");

    graph.dispose();
  });

  it("subscribes to SyncTopic.EXTENSIBILITY and reduces HOOKS_UPDATED, PLUGINS_UPDATED, and AUTOMATION_RUN_RECORDED deltas", async () => {
    const env = createExtensibilityTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "nav.setSettingsSection", section: "hooks" });
    expect(graph.getState().settingsSection).toBe("hooks");

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const subscribedTopics = env.sentHellos[0]?.cursors.map((c) => c.topic) ?? [];
    expect(subscribedTopics).toContain(SyncTopic.EXTENSIBILITY);

    env.emitReplayComplete(SyncTopic.EXTENSIBILITY, 0n);

    env.emitSyncDelta(
      SyncDeltaOp.HOOKS_UPDATED,
      toBinary(
        HooksListResponseSchema,
        create(HooksListResponseSchema, {
          configPath: "/repo/.solir/hooks.json",
          hooks: [
            {
              id: "hook-sync-1",
              name: "Pre-Compact Guard",
              event: HookEventKind.PRE_COMPACT,
              command: "sh",
              args: ["-c", "true"],
              sourcePath: ".solir/hooks.json",
              contentSha256: "deadbeef",
              trustStatus: HookTrustStatus.MODIFIED,
              enabled: true,
              timeoutMs: 2500,
            },
          ],
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 1n }
    );
    expect(graph.getState().hooksConfigPath).toBe("/repo/.solir/hooks.json");
    expect(graph.getState().hooks).toHaveLength(1);
    expect(graph.getState().hooks[0]).toMatchObject({
      id: "hook-sync-1",
      event: "preCompact",
      trustStatus: "modified",
    });

    env.emitSyncDelta(
      SyncDeltaOp.PLUGINS_UPDATED,
      toBinary(
        PluginsListResponseSchema,
        create(PluginsListResponseSchema, {
          plugins: [
            {
              id: "plug-sync-1",
              name: "Git Graph",
              version: "2.0.0",
              description: "Visualizes commits",
              author: "Solir",
              installed: true,
              enabled: true,
              signatureVerified: true,
              signatureScheme: "Ed25519+ML-DSA-87",
              permissionFingerprint: "fp-sync",
              capabilities: ["read_git"],
            },
          ],
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 2n }
    );
    expect(graph.getState().plugins.map((p) => p.id)).toEqual(["plug-sync-1"]);

    env.emitSyncDelta(
      SyncDeltaOp.AUTOMATION_RUN_RECORDED,
      toBinary(
        AutomationRunRecordSchema,
        create(AutomationRunRecordSchema, {
          runId: "run-sync-1",
          automationId: "auto-1",
          sessionId: "sess-a1",
          triggerKind: "cron",
          status: "dispatched",
          precheckExitCode: 0,
          startedAt: "2026-12-12T17:45:00Z",
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 3n }
    );
    env.emitSyncDelta(
      SyncDeltaOp.AUTOMATION_RUN_RECORDED,
      toBinary(
        AutomationRunRecordSchema,
        create(AutomationRunRecordSchema, {
          runId: "run-sync-2",
          automationId: "auto-1",
          triggerKind: "cron",
          status: "deferred_wake_settle",
          precheckExitCode: 0,
          startedAt: "2026-12-12T17:46:00Z",
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 4n }
    );
    const runs = graph.getState().automationRunHistory["auto-1"]?.runs ?? [];
    expect(runs.map((r) => r.runId)).toEqual(["run-sync-2", "run-sync-1"]);
    expect(runs[0]?.status).toBe("deferred_wake_settle");
    expect(runs[1]?.status).toBe("dispatched");

    env.emitSyncDelta(
      SyncDeltaOp.PLUGIN_ACTION_RESULT,
      toBinary(
        PluginRunActionResponseSchema,
        create(PluginRunActionResponseSchema, {
          pluginId: "plug-sync-1",
          panelId: "panel-graph",
          action: "refresh",
          exitCode: 0,
          stdout: "HEAD at abc123",
          stderr: "",
          a2uiSurfaceJson: '{"version":"1.0","createSurface":{"surfaceId":"s-sync"}}',
          durationMs: 37n,
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 5n }
    );
    expect(graph.getState().pluginActionResults["plug-sync-1:panel-graph"]).toEqual({
      pluginId: "plug-sync-1",
      panelId: "panel-graph",
      action: "refresh",
      exitCode: 0,
      stdout: "HEAD at abc123",
      stderr: "",
      a2uiSurfaceJson: '{"version":"1.0","createSurface":{"surfaceId":"s-sync"}}',
      durationMs: 37,
    });

    graph.dispose();
  });

  it("dispatches plugins.runAction via CLEF_OP_PLUGINS_RUN_ACTION, tracks busy state, stores results, and toasts on failure", async () => {
    const busySnapshots: (string | null)[] = [];
    let shouldFail = false;
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.PLUGINS_RUN_ACTION]: (req) => {
        if (shouldFail) return new Uint8Array();
        const input = fromBinary(PluginRunActionRequestSchema, req.payload);
        return toBinary(
          PluginRunActionResponseSchema,
          create(PluginRunActionResponseSchema, {
            pluginId: input.pluginId,
            panelId: input.panelId,
            action: input.action,
            exitCode: 0,
            stdout: `ran ${input.action} for ${input.projectId}`,
            stderr: "",
            a2uiSurfaceJson: '{"version":"1.0","createSurface":{"surfaceId":"surf-live"}}',
            durationMs: 84n,
          })
        );
      },
      [ClefOp.PLUGINS_REMOVE]: (req) => {
        const input = fromBinary(PluginRemoveRequestSchema, req.payload);
        return toBinary(
          PluginRemoveResponseSchema,
          create(PluginRemoveResponseSchema, {
            pluginId: input.pluginId,
            removed: true,
          })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    const unsub = graph.subscribe((state) => {
      busySnapshots.push(state.pluginActionBusyKey);
    });

    await graph.dispatcher.dispatch({
      kind: "plugins.runAction",
      pluginId: "plug-metrics",
      panelId: "panel-1",
      action: "refresh",
      projectId: "proj-1",
      payloadJson: '{"limit":5}',
    });

    const runReq = env.sentRequests.find((r) => r.op === ClefOp.PLUGINS_RUN_ACTION);
    expect(runReq).toBeDefined();
    const decodedRun = fromBinary(PluginRunActionRequestSchema, runReq!.payload);
    expect(decodedRun.pluginId).toBe("plug-metrics");
    expect(decodedRun.panelId).toBe("panel-1");
    expect(decodedRun.action).toBe("refresh");
    expect(decodedRun.projectId).toBe("proj-1");
    expect(decodedRun.payloadJson).toBe('{"limit":5}');

    expect(busySnapshots).toContain("plug-metrics:panel-1:refresh");
    expect(graph.getState().pluginActionBusyKey).toBeNull();
    expect(graph.getState().pluginActionResults["plug-metrics:panel-1"]).toEqual({
      pluginId: "plug-metrics",
      panelId: "panel-1",
      action: "refresh",
      exitCode: 0,
      stdout: "ran refresh for proj-1",
      stderr: "",
      a2uiSurfaceJson: '{"version":"1.0","createSurface":{"surfaceId":"surf-live"}}',
      durationMs: 84,
    });

    shouldFail = true;
    await graph.dispatcher.dispatch({
      kind: "plugins.runAction",
      pluginId: "plug-metrics",
      panelId: "panel-1",
      action: "export_csv",
    });
    expect(graph.getState().pluginActionBusyKey).toBeNull();
    expect(graph.getState().toastMessage).toContain("worker sandbox denied action");

    await graph.dispatcher.dispatch({ kind: "plugins.remove", pluginId: "plug-metrics" });
    expect(graph.getState().pluginActionResults["plug-metrics:panel-1"]).toBeUndefined();

    unsub();
    graph.dispose();
  });

  it("validates L0 external and boundary IM channel and updater intents", async () => {
    expect(parseExternalAppIntent({ kind: "im.channelsList" })).toEqual({
      kind: "im.channelsList",
    });
    expect(
      parseExternalAppIntent({
        kind: "im.channelUpsert",
        id: "im-feishu-1",
        provider: "feishu",
        displayName: "Engineering Ops",
        appId: "cli_12345",
        defaultChatId: "oc_999",
        defaultProjectId: "proj-1",
        locale: "en-US",
        enabled: true,
        allowNonRedlineApproval: true,
        credentialKeyRef: "im:im-feishu-1:secret",
      })
    ).toEqual({
      kind: "im.channelUpsert",
      id: "im-feishu-1",
      provider: "feishu",
      displayName: "Engineering Ops",
      appId: "cli_12345",
      defaultChatId: "oc_999",
      defaultProjectId: "proj-1",
      locale: "en-US",
      enabled: true,
      allowNonRedlineApproval: true,
      credentialKeyRef: "im:im-feishu-1:secret",
    });
    expect(
      parseExternalAppIntent({ kind: "im.channelToggle", id: "im-1", enabled: false })
    ).toEqual({
      kind: "im.channelToggle",
      id: "im-1",
      enabled: false,
    });
    expect(parseExternalAppIntent({ kind: "im.channelDelete", id: "im-1" })).toEqual({
      kind: "im.channelDelete",
      id: "im-1",
    });
    expect(
      parseExternalAppIntent({ kind: "updater.check", channel: "stable", manifestJson: "{}" })
    ).toEqual({
      kind: "updater.check",
      channel: "stable",
      manifestJson: "{}",
    });
    expect(
      parseExternalAppIntent({
        kind: "updater.stage",
        manifestJson: '{"version":"1.2.0"}',
        bundlePath: "/tmp/solir-1.2.0.tar.zst",
        ed25519SigHex: "aa",
        mlDsa87SigHex: "bb",
      })
    ).toEqual({
      kind: "updater.stage",
      manifestJson: '{"version":"1.2.0"}',
      bundlePath: "/tmp/solir-1.2.0.tar.zst",
      ed25519SigHex: "aa",
      mlDsa87SigHex: "bb",
      ed25519PubHex: undefined,
      mlDsa87PubHex: undefined,
    });

    expect(() =>
      parseExternalAppIntent({
        kind: "im.channelUpsert",
        provider: "telegram",
        displayName: "Bad",
        appId: "app-1",
      })
    ).toThrow(/invalid field "provider"/);
    expect(() =>
      parseExternalAppIntent({ kind: "im.channelToggle", id: "im-1", enabled: "yes" })
    ).toThrow(/invalid field "enabled"/);
    expect(() => parseExternalAppIntent({ kind: "updater.stage", manifestJson: "{}" })).toThrow(
      /invalid field "bundlePath"/
    );

    const env = createExtensibilityTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "im.channelUpsert",
      provider: "slack",
      displayName: "   ",
      appId: "xapp-1",
    });
    expect(graph.getState().toastMessage).toBe("Display name and App ID are required");

    await graph.dispatcher.dispatch({ kind: "im.channelToggle", id: "   ", enabled: true });
    await graph.dispatcher.dispatch({ kind: "im.channelDelete", id: "" });
    await graph.dispatcher.dispatch({
      kind: "updater.stage",
      manifestJson: "   ",
      bundlePath: "/tmp/bundle.tar.zst",
    });
    expect(graph.getState().toastMessage).toBe("Update manifest and bundle path are required");
    expect(env.sentRequests).toHaveLength(0);

    graph.dispose();
  });

  it("handles IM channels list, upsert, toggle, delete with Keychain cleanup, and IM_UPDATED sync delta", async () => {
    const channelMap = new Map<string, ImChannelEntry>();
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.IM_CHANNELS_LIST]: () =>
        toBinary(
          ImChannelsListResponseSchema,
          create(ImChannelsListResponseSchema, {
            channels: Array.from(channelMap.values()),
          })
        ),
      [ClefOp.IM_CHANNEL_UPSERT]: (req) => {
        const input = fromBinary(ImChannelUpsertRequestSchema, req.payload);
        const entry = create(ImChannelEntrySchema, {
          id: input.id || "im-feishu-1",
          provider: input.provider,
          displayName: input.displayName,
          appId: input.appId,
          defaultChatId: input.defaultChatId,
          defaultProjectId: input.defaultProjectId,
          locale: input.locale,
          enabled: input.enabled,
          allowNonRedlineApproval: input.allowNonRedlineApproval,
          hasCredentials: Boolean(input.credentialKeyRef),
          connectionState: resolveImConnState(input.enabled),
          lastError: "",
          updatedAt: "2026-12-14T10:00:00Z",
        });
        channelMap.set(entry.id, entry);
        return toBinary(ImChannelEntrySchema, entry);
      },
      [ClefOp.IM_CHANNEL_TOGGLE]: (req) => {
        const input = fromBinary(ImChannelToggleRequestSchema, req.payload);
        const updated = buildToggledImEntry(channelMap.get(input.id), input.id, input.enabled);
        channelMap.set(updated.id, updated);
        return toBinary(ImChannelEntrySchema, updated);
      },
      [ClefOp.IM_CHANNEL_DELETE]: (req) => {
        const input = fromBinary(ImChannelDeleteRequestSchema, req.payload);
        channelMap.delete(input.id);
        return toBinary(
          ImChannelDeleteResponseSchema,
          create(ImChannelDeleteResponseSchema, { id: input.id, deleted: true })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "im.channelUpsert",
      id: "im-feishu-1",
      provider: "feishu",
      displayName: "Release Bot",
      appId: "cli_a1b2c3",
      defaultChatId: "oc_release",
      allowNonRedlineApproval: true,
      credentialKeyRef: imChannelSecretKey("im-feishu-1"),
    });

    const upsertReq = env.sentRequests.find((r) => r.op === ClefOp.IM_CHANNEL_UPSERT);
    expect(upsertReq).toBeDefined();
    const decodedUpsert = fromBinary(ImChannelUpsertRequestSchema, upsertReq!.payload);
    expect(decodedUpsert.credentialKeyRef).toBe("im:im-feishu-1:secret");
    expect(graph.getState().imChannelsLoading).toBe(false);
    expect(graph.getState().imChannels).toHaveLength(1);
    expect(graph.getState().imChannels[0]).toMatchObject({
      id: "im-feishu-1",
      provider: "feishu",
      displayName: "Release Bot",
      appId: "cli_a1b2c3",
      defaultChatId: "oc_release",
      hasCredentials: true,
      allowNonRedlineApproval: true,
      connectionState: "connected",
    });

    await graph.dispatcher.dispatch({
      kind: "im.channelToggle",
      id: "im-feishu-1",
      enabled: false,
    });
    expect(graph.getState().imChannels[0]?.enabled).toBe(false);
    expect(graph.getState().imChannels[0]?.connectionState).toBe("disabled");
    expect(graph.getState().toastMessage).toContain("Disabled IM channel");

    await graph.dispatcher.dispatch({ kind: "im.channelsList" });
    expect(graph.getState().imChannels).toHaveLength(1);

    await graph.dispatcher.dispatch({ kind: "im.channelDelete", id: "im-feishu-1" });
    expect(graph.getState().imChannels).toHaveLength(0);
    expect(env.deletedSecrets).toContain("im:im-feishu-1:secret");

    env.emitSyncDelta(
      SyncDeltaOp.IM_UPDATED,
      toBinary(
        ImChannelsListResponseSchema,
        create(ImChannelsListResponseSchema, {
          channels: [
            {
              id: "im-slack-1",
              provider: "slack",
              displayName: "Slack Socket Ops",
              appId: "A012345",
              enabled: true,
              hasCredentials: true,
              connectionState: "connecting",
            },
          ],
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 1n }
    );
    expect(graph.getState().imChannels).toHaveLength(1);
    expect(graph.getState().imChannels[0]).toMatchObject({
      id: "im-slack-1",
      provider: "slack",
      connectionState: "connecting",
    });

    graph.dispose();
  });

  it("handles updater.check, updater.stage, updaterBusy lifecycle, and UPDATER_STATE sync delta", async () => {
    const busyTrace: boolean[] = [];
    const handlers: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.UPDATER_CHECK]: (req) => {
        const input = fromBinary(UpdaterCheckRequestSchema, req.payload);
        return toBinary(
          UpdaterStatusResponseSchema,
          create(UpdaterStatusResponseSchema, {
            currentVersion: "1.0.0",
            latestVersion: "1.1.0",
            updateAvailable: true,
            verifiedDualPqc: true,
            stagedVersion: "",
            status: "update_available",
            detail: `channel=${input.channel || "stable"} Ed25519+ML-DSA-87 verified`,
            checkedAt: "2026-12-14T10:05:00Z",
          })
        );
      },
      [ClefOp.UPDATER_STAGE]: (req) => {
        const input = fromBinary(UpdaterStageRequestSchema, req.payload);
        return toBinary(
          UpdaterStageResponseSchema,
          create(UpdaterStageResponseSchema, {
            staged: Boolean(input.ed25519SigHex && input.mlDsa87SigHex),
            version: "1.1.0",
            stageDir: "/Users/test/.solir/updater/staged/1.1.0",
            detail: "Dual-signature verified and staged",
          })
        );
      },
    };
    const env = createExtensibilityTestHarness((req) => handlers[req.op]?.(req) ?? null);
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    const unsub = graph.subscribe((state) => {
      busyTrace.push(state.updaterBusy);
    });

    await graph.dispatcher.dispatch({ kind: "updater.check", channel: "stable" });
    expect(busyTrace).toContain(true);
    expect(graph.getState().updaterBusy).toBe(false);
    expect(graph.getState().updaterStatus).toEqual({
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateAvailable: true,
      verifiedDualPqc: true,
      stagedVersion: undefined,
      status: "update_available",
      detail: "channel=stable Ed25519+ML-DSA-87 verified",
      checkedAt: "2026-12-14T10:05:00Z",
    });
    expect(graph.getState().toastMessage).toBe("Signed update 1.1.0 available");

    await graph.dispatcher.dispatch({
      kind: "updater.stage",
      manifestJson: '{"version":"1.1.0"}',
      bundlePath: "/tmp/solir-1.1.0.tar.zst",
      ed25519SigHex: "aa".repeat(64),
      mlDsa87SigHex: "bb".repeat(64),
    });
    expect(graph.getState().updaterBusy).toBe(false);
    expect(graph.getState().updaterStatus).toMatchObject({
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      verifiedDualPqc: true,
      stagedVersion: "1.1.0",
      stageDir: "/Users/test/.solir/updater/staged/1.1.0",
      status: "staged",
      detail: "Dual-signature verified and staged",
    });
    expect(graph.getState().toastMessage).toBe("Staged signed update 1.1.0");

    env.emitSyncDelta(
      SyncDeltaOp.UPDATER_STATE,
      toBinary(
        UpdaterStatusResponseSchema,
        create(UpdaterStatusResponseSchema, {
          currentVersion: "1.1.0",
          latestVersion: "1.1.0",
          updateAvailable: false,
          verifiedDualPqc: true,
          stagedVersion: "",
          status: "up_to_date",
          detail: "Running latest signed release",
          checkedAt: "2026-12-14T10:15:00Z",
        })
      ),
      { topic: SyncTopic.EXTENSIBILITY, seq: 1n }
    );
    expect(graph.getState().updaterStatus).toEqual({
      currentVersion: "1.1.0",
      latestVersion: "1.1.0",
      updateAvailable: false,
      verifiedDualPqc: true,
      stagedVersion: undefined,
      status: "up_to_date",
      detail: "Running latest signed release",
      checkedAt: "2026-12-14T10:15:00Z",
    });

    unsub();
    graph.dispose();
  });

  it("handles plugin configure, testConnection, reconnect, action, and session.takeoverLocal", async () => {
    const env = createExtensibilityTestHarness((req) => {
      if (req.op === ClefOp.PLUGINS_CONFIGURE) {
        return toBinary(
          PluginEntrySchema,
          create(PluginEntrySchema, {
            id: "solir.fake",
            name: "Fake Plugin",
            version: "1.0.0",
            installed: true,
            enabled: true,
            signatureVerified: true,
            configSchema: [
              {
                key: "host",
                labelKey: "fake.host",
                kind: "text",
                defaultValue: "api.fake.local",
              },
              {
                key: "token",
                labelKey: "fake.token",
                kind: "secret",
                keychainRef: "solir.plugin.fake.token",
                required: true,
              },
            ],
            configValues: { host: "custom.fake.local" },
            runtimeStatus: {
              state: PluginConnectionState.CONNECTED,
              accountLabel: "bot-user",
              registeredTools: ["fake_ping"],
              configuredRefs: { "solir.plugin.fake.token": true },
            },
          })
        );
      }
      if (req.op === ClefOp.PLUGINS_TEST_CONNECTION) {
        return toBinary(
          PluginTestConnectionResponseSchema,
          create(PluginTestConnectionResponseSchema, {
            pluginId: "solir.fake",
            ok: true,
            state: PluginConnectionState.CONNECTED,
            accountLabel: "bot-user",
            message: "Verified bot-user",
          })
        );
      }
      if (req.op === ClefOp.PLUGINS_RECONNECT) {
        return toBinary(
          PluginEntrySchema,
          create(PluginEntrySchema, {
            id: "solir.fake",
            name: "Fake Plugin",
            version: "1.0.0",
            installed: true,
            enabled: true,
            signatureVerified: true,
            runtimeStatus: {
              state: PluginConnectionState.CONNECTED,
              accountLabel: "bot-user",
            },
          })
        );
      }
      if (req.op === ClefOp.PLUGINS_ACTION) {
        return toBinary(
          PluginActionResponseSchema,
          create(PluginActionResponseSchema, {
            pluginId: "solir.fake",
            ok: true,
            message: "Action completed",
            resultJson: '{"ok":true}',
          })
        );
      }
      if (req.op === ClefOp.SESSION_TAKEOVER_LOCAL) {
        return toBinary(
          SessionSchema,
          create(SessionSchema, {
            id: "sess-1",
            title: "Main",
            projectId: "proj-1",
            toolId: "claude",
            source: "feishu",
            returnRoutePluginId: "solir.feishu",
            returnRouteActive: false,
          })
        );
      }
      return null;
    });

    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({
        kind: "plugins.configure",
        pluginId: "solir.fake",
        configValues: { host: "custom.fake.local" },
      })
    );
    const configured = graph.getState().plugins.find((p) => p.id === "solir.fake");
    expect(configured?.configValues.host).toBe("custom.fake.local");
    expect(configured?.runtimeStatus?.state).toBe("connected");
    expect(configured?.runtimeStatus?.configuredRefs["solir.plugin.fake.token"]).toBe(true);

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({
        kind: "plugins.testConnection",
        pluginId: "solir.fake",
      })
    );
    expect(graph.getState().pluginTestResults["solir.fake"]).toMatchObject({
      ok: true,
      accountLabel: "bot-user",
      state: "connected",
    });

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({
        kind: "plugins.reconnect",
        pluginId: "solir.fake",
      })
    );
    await graph.dispatcher.dispatch(
      parseExternalAppIntent({
        kind: "plugins.action",
        pluginId: "solir.fake",
        panelId: "panel-1",
        action: "refresh",
      })
    );
    expect(graph.getState().pluginLastActionResult).toMatchObject({
      pluginId: "solir.fake",
      ok: true,
      message: "Action completed",
    });

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({
        kind: "session.takeoverLocal",
        sessionId: "sess-1",
      })
    );
    const takenOver = graph.getState().sessions.find((s) => s.id === "sess-1");
    expect(takenOver?.source).toBe("feishu");
    expect(takenOver?.returnRouteActive).toBe(false);

    graph.dispose();
  });
});
