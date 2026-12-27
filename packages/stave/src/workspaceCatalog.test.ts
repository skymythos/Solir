import { describe, expect, it } from "vite-plus/test";
import {
  AgentProfileSchema,
  AutomationSchema,
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  DeleteAutomationRequestSchema,
  DeleteAutomationResponseSchema,
  DeleteProfileRequestSchema,
  DeleteProfileResponseSchema,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListAutomationsResponseSchema,
  ListProfilesResponseSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunAutomationRequestSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  TurnEventSchema,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent, parseIntentAtBoundary } from "./index";

function makeTestCapabilities(): Capabilities {
  return {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
}

function makeCatalogTestNative() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const rpcHandlers: Readonly<Record<number, (reqId: string, payload: Uint8Array) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            profiles: [
              {
                id: "prof-init",
                name: "Initial Agent",
                role: "Helper",
                description: "Seeded",
                defaultToolId: "claude",
                completedCount: 1,
              },
            ],
            automations: [
              {
                id: "auto-init",
                name: "Initial Auto",
                toolId: "claude",
                prompt: "Check repo",
                schedule: "manual",
                enabled: true,
              },
            ],
          })
        )
      );
    },
    [ClefOp.PROFILES_UPSERT]: (reqId, payload) => {
      const input = fromBinary(AgentProfileSchema, payload);
      replyOk(
        reqId,
        toBinary(
          AgentProfileSchema,
          create(AgentProfileSchema, {
            id: input.id || "prof-created",
            name: input.name,
            role: input.role,
            description: input.description,
            defaultToolId: input.defaultToolId || "claude",
            systemPrompt: input.systemPrompt,
            completedCount: input.completedCount,
          })
        )
      );
    },
    [ClefOp.PROFILES_DELETE]: (reqId, payload) => {
      const input = fromBinary(DeleteProfileRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          DeleteProfileResponseSchema,
          create(DeleteProfileResponseSchema, { profileId: input.profileId, deleted: true })
        )
      );
    },
    [ClefOp.AUTOMATIONS_UPSERT]: (reqId, payload) => {
      const input = fromBinary(AutomationSchema, payload);
      replyOk(
        reqId,
        toBinary(
          AutomationSchema,
          create(AutomationSchema, {
            id: input.id || "auto-created",
            name: input.name,
            projectId: input.projectId,
            toolId: input.toolId || "claude",
            prompt: input.prompt,
            schedule: input.schedule || "manual",
            enabled: input.enabled,
          })
        )
      );
    },
    [ClefOp.AUTOMATIONS_DELETE]: (reqId, payload) => {
      const input = fromBinary(DeleteAutomationRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          DeleteAutomationResponseSchema,
          create(DeleteAutomationResponseSchema, {
            automationId: input.automationId,
            deleted: true,
          })
        )
      );
    },
    [ClefOp.AUTOMATIONS_RUN]: (reqId, payload) => {
      const input = fromBinary(RunAutomationRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          TurnEventSchema,
          create(TurnEventSchema, {
            sessionId: `sess-run-${input.automationId}`,
            runId: "run-auto-1",
          })
        )
      );
    },
  };

  const emitReplayCompleteForHello = (frameBytes: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, {
      kind: FRAME_KIND.SYNC_HELLO,
      payload: frameBytes,
    });
    for (const cursor of hello.cursors) {
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: cursor.topic,
          epoch: 1n,
          seq: 0n,
          op: SyncDeltaOp.REPLAY_COMPLETE,
          payload: toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: cursor.topic,
              epoch: 1n,
              lastSeq: 0n,
              replayedCount: 0,
            })
          ),
        })
      );
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          emitReplayCompleteForHello(f.payload);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        rpcHandlers[req.op]?.(req.reqId, req.payload);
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
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  return { native, sentOps, emit };
}

describe("Workspace catalog intents, controllers, and sync reducers", () => {
  it("validates L0 boundary and external intents for profiles, automations, and composer seed", () => {
    expect(parseIntentAtBoundary({ kind: "profile.upsert", name: "   " }).ok).toBe(false);
    expect(
      parseIntentAtBoundary({ kind: "automation.upsert", name: "Check", prompt: "   " }).ok
    ).toBe(false);
    const parsedSeed = parseIntentAtBoundary({
      kind: "composer.seedDraft",
      text: "  Create a release agent  ",
      switchToChat: true,
    });
    expect(parsedSeed.ok).toBe(true);
    if (parsedSeed.ok && parsedSeed.intent.kind === "composer.seedDraft") {
      expect(parsedSeed.intent.text).toBe("Create a release agent");
      expect(parsedSeed.intent.switchToChat).toBe(true);
    }

    expect(
      parseExternalAppIntent({
        kind: "profile.upsert",
        name: "QA",
        role: "Verifier",
        defaultModelId: "codex",
      }).kind
    ).toBe("profile.upsert");
    expect(parseExternalAppIntent({ kind: "profile.delete", profileId: "p-1" }).kind).toBe(
      "profile.delete"
    );
    expect(
      parseExternalAppIntent({
        kind: "automation.upsert",
        name: "Nightly",
        prompt: "Run suite",
        schedule: "@daily",
        enabled: true,
      }).kind
    ).toBe("automation.upsert");
    expect(parseExternalAppIntent({ kind: "automation.delete", automationId: "a-1" }).kind).toBe(
      "automation.delete"
    );
    expect(parseExternalAppIntent({ kind: "automation.run", automationId: "a-1" }).kind).toBe(
      "automation.run"
    );
    expect(
      parseExternalAppIntent({ kind: "ui.setEmployeeEditor", open: true, employeeId: null }).kind
    ).toBe("ui.setEmployeeEditor");
    expect(parseExternalAppIntent({ kind: "ui.setAutomationEditor", open: false }).kind).toBe(
      "ui.setAutomationEditor"
    );
    expect(
      parseExternalAppIntent({
        kind: "session.create",
        title: "Agent Chat",
        agentProfileId: "p-1",
      }).kind
    ).toBe("session.create");
  });

  it("dispatches CRUD/run RPCs, seeds composer draft, and applies live SyncDeltas", async () => {
    const { native, emit } = makeCatalogTestNative();
    const graph = createObjectGraph({ native, capabilities: makeTestCapabilities() });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    expect(graph.getState().employees.map((e) => e.id)).toEqual(["prof-init"]);
    expect(graph.getState().automations.map((a) => a.id)).toEqual(["auto-init"]);

    await graph.dispatcher.dispatch({ kind: "ui.setEmployeeEditor", open: true });
    expect(graph.getState().employeeEditorOpen).toBe(true);
    await graph.dispatcher.dispatch({
      kind: "profile.upsert",
      name: "Release Guardian",
      role: "QA",
      defaultModelId: "codex",
      systemPrompt: "Verify all tests",
    });
    expect(graph.getState().employeeEditorOpen).toBe(false);
    expect(graph.getState().employees.some((e) => e.id === "prof-created")).toBe(true);

    await graph.dispatcher.dispatch({ kind: "profile.delete", profileId: "prof-created" });
    expect(graph.getState().employees.some((e) => e.id === "prof-created")).toBe(false);

    await graph.dispatcher.dispatch({ kind: "ui.setAutomationEditor", open: true });
    expect(graph.getState().automationEditorOpen).toBe(true);
    await graph.dispatcher.dispatch({
      kind: "automation.upsert",
      name: "Daily Lint",
      prompt: "Run pnpm lint:stave",
      schedule: "@daily",
      enabled: true,
    });
    expect(graph.getState().automationEditorOpen).toBe(false);
    expect(graph.getState().automations.some((a) => a.id === "auto-created")).toBe(true);

    await graph.dispatcher.dispatch({ kind: "automation.run", automationId: "auto-created" });
    expect(graph.getState().activeSessionId).toBe("sess-run-auto-created");
    expect(graph.getState().activeTab).toBe("chat");

    await graph.dispatcher.dispatch({ kind: "automation.delete", automationId: "auto-created" });
    expect(graph.getState().automations.some((a) => a.id === "auto-created")).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "composer.seedDraft",
      text: "Create a docs agent",
      switchToChat: true,
    });
    expect(graph.getState().composerDraft).toBe("Create a docs agent");
    expect(graph.getState().composerDraftNonce).toBe(1);
    expect(graph.getState().activeTab).toBe("chat");

    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.WORKSPACE,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.PROFILES_UPDATED,
        payload: toBinary(
          ListProfilesResponseSchema,
          create(ListProfilesResponseSchema, {
            profiles: [
              {
                id: "prof-sync",
                name: "Synced Employee",
                role: "Sync",
                description: "From chat tool",
                defaultToolId: "claude",
                completedCount: 2,
              },
            ],
          })
        ),
      })
    );
    expect(graph.getState().employees.map((e) => e.id)).toEqual(["prof-sync"]);

    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.WORKSPACE,
        epoch: 1n,
        seq: 2n,
        op: SyncDeltaOp.AUTOMATIONS_UPDATED,
        payload: toBinary(
          ListAutomationsResponseSchema,
          create(ListAutomationsResponseSchema, {
            automations: [
              {
                id: "auto-sync",
                name: "Synced Auto",
                toolId: "codex",
                prompt: "Check sync",
                schedule: "@hourly",
                enabled: true,
              },
            ],
          })
        ),
      })
    );
    expect(graph.getState().automations.map((a) => a.id)).toEqual(["auto-sync"]);
  });
});
