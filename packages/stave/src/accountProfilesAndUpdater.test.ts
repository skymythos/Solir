import { describe, expect, it } from "vite-plus/test";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  CheckToolUpdatesRequestSchema,
  ClefOp,
  FRAME_KIND,
  ListToolsResponseSchema,
  RateLimitHitNoticeSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxDriverKind,
  SandboxProfileDeleteRequestSchema,
  SandboxProfileDeleteResponseSchema,
  SandboxProfileListResponseSchema,
  SandboxProfileSetActiveRequestSchema,
  SandboxProfileSetFailoverRequestSchema,
  SandboxProfileUpsertRequestSchema,
  SandboxSettingsSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  ToolSource,
  TurnEventSchema,
  UpgradeToolRequestSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { createObjectGraph, parseExternalAppIntent } from "./index";

function createCapabilities(): Capabilities {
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

function makeSandboxSettingsBytes(opts: {
  readonly activeProfileId: string;
  readonly profiles: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly homePath: string;
    readonly priority: number;
    readonly emailHint: string;
    readonly cooldownUntilUnix?: bigint;
    readonly cooldownReason?: string;
    readonly authenticatedTools?: { [key: string]: boolean };
  }>;
  readonly autoSwitchByTool?: { [key: string]: boolean };
  readonly failoverOrderByTool?: { [key: string]: { profileIds: string[] } };
  readonly defaultCooldownSeconds?: number;
}): Uint8Array {
  return toBinary(
    SandboxSettingsSchema,
    create(SandboxSettingsSchema, {
      rootPath: "/tmp/solir-sb",
      driver: SandboxDriverKind.OS_NATIVE,
      activeProfileId: opts.activeProfileId,
      profiles: opts.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        homePath: p.homePath,
        priority: p.priority,
        emailHint: p.emailHint,
        cooldownUntilUnix: p.cooldownUntilUnix ?? 0n,
        cooldownReason: p.cooldownReason ?? "",
        authenticatedTools: p.authenticatedTools ?? {},
      })),
      discovery: { allowPathScan: true, allowAuthCheck: true, grantedAtUnix: 10n },
      autoSwitchByTool: opts.autoSwitchByTool ?? {},
      failoverOrderByTool: opts.failoverOrderByTool ?? {},
      defaultCooldownSeconds: opts.defaultCooldownSeconds ?? 300,
    })
  );
}

function makeMockHarness() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  let seq = 0n;

  let activeProfileId = "default";
  let profiles: Array<{
    id: string;
    name: string;
    homePath: string;
    priority: number;
    emailHint: string;
    cooldownUntilUnix: bigint;
    cooldownReason: string;
    authenticatedTools: { [key: string]: boolean };
  }> = [
    {
      id: "default",
      name: "Primary",
      homePath: "/tmp/solir-sb/profiles/default/home",
      priority: 1,
      emailHint: "main@solir.dev",
      cooldownUntilUnix: 0n,
      cooldownReason: "",
      authenticatedTools: { claude: true, codex: false },
    },
  ];
  let autoSwitchByTool: { [key: string]: boolean } = { claude: false };
  let failoverOrderByTool: { [key: string]: { profileIds: string[] } } = {
    claude: { profileIds: ["default"] },
  };
  let defaultCooldownSeconds = 300;
  let claudeVersion = "1.0.10";
  let claudeUpdateAvailable = true;

  const emitFrame = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const respond = (reqId: string, payload: Uint8Array) => {
    emitFrame(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
  };

  const currentSandboxBytes = () =>
    makeSandboxSettingsBytes({
      activeProfileId,
      profiles,
      autoSwitchByTool,
      failoverOrderByTool,
      defaultCooldownSeconds,
    });

  const currentToolsBytes = () =>
    toBinary(
      ListToolsResponseSchema,
      create(ListToolsResponseSchema, {
        discoveryEnabled: true,
        miseDetected: false,
        tools: [
          {
            id: "claude",
            name: "Claude Code",
            installed: true,
            source: ToolSource.HOST,
            binaryPath: "/opt/homebrew/bin/claude",
            version: claudeVersion,
            authenticated: true,
            loginHint: "claude auth login",
            latestVersion: "1.0.12",
            updateAvailable: claudeUpdateAvailable,
            releaseNotesUrl: "https://example.com/claude/releases",
            checkedAtUnix: 1700000000n,
            upgradeMethod: "homebrew",
          },
        ],
      })
    );

  const opHandlers: Readonly<Record<number, (req: RpcRequest) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (req) => {
      respond(
        req.reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            daemonPublicKeyHex: "aa",
            sandbox: fromBinary(SandboxSettingsSchema, currentSandboxBytes()),
            tools: fromBinary(ListToolsResponseSchema, currentToolsBytes()).tools,
          })
        )
      );
    },
    [ClefOp.SANDBOX_PROFILE_LIST]: (req) => {
      respond(
        req.reqId,
        toBinary(
          SandboxProfileListResponseSchema,
          create(SandboxProfileListResponseSchema, {
            activeProfileId,
            profiles,
            autoSwitchByTool,
            failoverOrderByTool,
            defaultCooldownSeconds,
          })
        )
      );
    },
    [ClefOp.SANDBOX_PROFILE_UPSERT]: (req) => {
      const body = fromBinary(SandboxProfileUpsertRequestSchema, req.payload);
      const id = body.id || "work-backup";
      profiles = [
        ...profiles.filter((p) => p.id !== id),
        {
          id,
          name: body.name,
          homePath: `/tmp/solir-sb/profiles/${id}/home`,
          priority: body.priority,
          emailHint: body.emailHint,
          cooldownUntilUnix: 0n,
          cooldownReason: "",
          authenticatedTools: { claude: true },
        },
      ];
      respond(req.reqId, currentSandboxBytes());
    },
    [ClefOp.SANDBOX_PROFILE_DELETE]: (req) => {
      const body = fromBinary(SandboxProfileDeleteRequestSchema, req.payload);
      profiles = profiles.filter((p) => p.id !== body.id);
      respond(
        req.reqId,
        toBinary(
          SandboxProfileDeleteResponseSchema,
          create(SandboxProfileDeleteResponseSchema, { id: body.id, deleted: true })
        )
      );
    },
    [ClefOp.SANDBOX_PROFILE_SET_ACTIVE]: (req) => {
      const body = fromBinary(SandboxProfileSetActiveRequestSchema, req.payload);
      activeProfileId = body.profileId;
      respond(req.reqId, currentSandboxBytes());
    },
    [ClefOp.SANDBOX_PROFILE_SET_FAILOVER]: (req) => {
      const body = fromBinary(SandboxProfileSetFailoverRequestSchema, req.payload);
      autoSwitchByTool = { ...autoSwitchByTool, [body.toolId]: body.autoSwitch };
      if (body.failoverProfileIds.length > 0) {
        failoverOrderByTool = {
          ...failoverOrderByTool,
          [body.toolId]: { profileIds: [...body.failoverProfileIds] },
        };
      }
      if (body.defaultCooldownSeconds > 0) {
        defaultCooldownSeconds = body.defaultCooldownSeconds;
      }
      respond(req.reqId, currentSandboxBytes());
    },
    [ClefOp.TOOLS_CHECK_UPDATES]: (req) => {
      respond(req.reqId, currentToolsBytes());
    },
    [ClefOp.TOOLS_UPGRADE]: (req) => {
      claudeVersion = "1.0.12";
      claudeUpdateAvailable = false;
      respond(req.reqId, currentToolsBytes());
    },
  };

  const handleOp = (req: RpcRequest) => {
    const fn = opHandlers[req.op];
    if (fn) {
      fn(req);
      return;
    }
    respond(req.reqId, new Uint8Array());
  };

  const replyReplayComplete = (helloPayload: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, {
      kind: FRAME_KIND.SYNC_HELLO,
      payload: helloPayload,
    });
    for (const cursor of hello.cursors) {
      emitFrame(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: cursor.topic,
          epoch: cursor.epoch,
          seq: cursor.lastSeq,
          op: SyncDeltaOp.REPLAY_COMPLETE,
          payload: toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: cursor.topic,
              epoch: cursor.epoch,
              lastSeq: cursor.lastSeq,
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
          replyReplayComplete(f.payload);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentRequests.push(req);
        handleOp(req);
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

  const emitSyncDelta = (
    topic: SyncTopic,
    op: SyncDeltaOp,
    sessionId: string,
    payload: Uint8Array
  ) => {
    seq += 1n;
    emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic,
        epoch: 1n,
        seq,
        op,
        sessionId,
        payload,
        timestampUnixMs: BigInt(Date.now()),
      })
    );
  };

  return {
    graph: createObjectGraph({ native, capabilities: createCapabilities() }),
    sentRequests,
    emitSyncDelta,
  };
}

describe("Wave 2A Stave account profiles, rate-limit sync, and CLI updater", () => {
  it("validates external intents for sandbox profiles, failover, rate-limit dismiss, and tool updates", () => {
    expect(
      parseExternalAppIntent({
        kind: "sandbox.profileUpsert",
        name: "Backup",
        priority: 2,
        emailHint: "backup@solir.dev",
      })
    ).toEqual({
      kind: "sandbox.profileUpsert",
      id: undefined,
      name: "Backup",
      priority: 2,
      emailHint: "backup@solir.dev",
    });

    expect(
      parseExternalAppIntent({
        kind: "sandbox.profileSetActive",
        profileId: "work-backup",
        sessionId: "sess-1",
        resumeAfterSwitch: true,
      })
    ).toEqual({
      kind: "sandbox.profileSetActive",
      profileId: "work-backup",
      sessionId: "sess-1",
      resumeAfterSwitch: true,
    });

    expect(
      parseExternalAppIntent({
        kind: "sandbox.profileSetFailover",
        toolId: "claude",
        autoSwitch: true,
        failoverProfileIds: ["default", "work-backup"],
        defaultCooldownSeconds: 600,
      })
    ).toEqual({
      kind: "sandbox.profileSetFailover",
      toolId: "claude",
      autoSwitch: true,
      failoverProfileIds: ["default", "work-backup"],
      defaultCooldownSeconds: 600,
    });

    expect(
      parseExternalAppIntent({
        kind: "tools.checkUpdates",
        toolIds: ["claude"],
        forceRefresh: true,
      })
    ).toEqual({
      kind: "tools.checkUpdates",
      toolIds: ["claude"],
      forceRefresh: true,
    });

    expect(parseExternalAppIntent({ kind: "rateLimit.dismiss", sessionId: "sess-1" })).toEqual({
      kind: "rateLimit.dismiss",
      sessionId: "sess-1",
    });

    expect(() =>
      parseExternalAppIntent({
        kind: "sandbox.profileSetFailover",
        toolId: "claude",
        autoSwitch: "yes",
      })
    ).toThrow(/L0 intent parse error/);
  });

  it("handles profile CRUD, failover policy, and rejects deleting default profile", async () => {
    const { graph, sentRequests } = makeMockHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({ kind: "sandbox.profileDelete", id: "default" });
    expect(sentRequests.some((r) => r.op === ClefOp.SANDBOX_PROFILE_DELETE)).toBe(false);
    expect(graph.getState().toastMessage).toContain("Default account profile cannot be deleted");

    await graph.dispatcher.dispatch({
      kind: "sandbox.profileUpsert",
      name: "Work Backup",
      priority: 2,
      emailHint: "work@solir.dev",
    });
    const upsertReq = sentRequests.find((r) => r.op === ClefOp.SANDBOX_PROFILE_UPSERT);
    expect(upsertReq).toBeTruthy();
    expect(fromBinary(SandboxProfileUpsertRequestSchema, upsertReq!.payload).emailHint).toBe(
      "work@solir.dev"
    );
    expect(graph.getState().sandbox?.profiles.map((p) => p.id)).toEqual(["default", "work-backup"]);

    await graph.dispatcher.dispatch({
      kind: "sandbox.profileSetFailover",
      toolId: "claude",
      autoSwitch: true,
      failoverProfileIds: ["default", "work-backup"],
      defaultCooldownSeconds: 420,
    });
    expect(graph.getState().sandbox?.autoSwitchByTool?.claude).toBe(true);
    expect(graph.getState().sandbox?.failoverOrderByTool?.claude).toEqual([
      "default",
      "work-backup",
    ]);
    expect(graph.getState().sandbox?.defaultCooldownSeconds).toBe(420);

    await graph.dispatcher.dispatch({ kind: "sandbox.profileList" });
    expect(sentRequests.some((r) => r.op === ClefOp.SANDBOX_PROFILE_LIST)).toBe(true);

    await graph.dispatcher.dispatch({ kind: "sandbox.profileDelete", id: "work-backup" });
    expect(graph.getState().sandbox?.profiles.map((p) => p.id)).toEqual(["default"]);

    graph.dispose();
  });

  it("tracks SYNC_DELTA_OP_RATE_LIMIT_HIT and clears on successful turn, switch, or dismiss", async () => {
    const { graph, sentRequests, emitSyncDelta } = makeMockHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const noticePayload = toBinary(
      RateLimitHitNoticeSchema,
      create(RateLimitHitNoticeSchema, {
        sessionId: "sess-rl-1",
        toolId: "claude",
        exhaustedProfileId: "default",
        exhaustedProfileName: "Primary",
        resetAtUnix: 1900000000n,
        nextCandidateProfileId: "work-backup",
        nextCandidateProfileName: "Work Backup",
        autoSwitchEnabled: false,
        autoSwitched: false,
        message: "Rate limit reached on Primary.",
      })
    );
    emitSyncDelta(SyncTopic.SESSIONS, SyncDeltaOp.RATE_LIMIT_HIT, "sess-rl-1", noticePayload);

    const hit = graph.getState().rateLimitHitBySession["sess-rl-1"];
    expect(hit).toBeTruthy();
    expect(hit?.exhaustedProfileName).toBe("Primary");
    expect(hit?.nextCandidateProfileId).toBe("work-backup");
    expect(hit?.resetAtUnix).toBe(1900000000);

    emitSyncDelta(
      SyncTopic.SESSIONS,
      SyncDeltaOp.TURN_COMPLETED,
      "sess-rl-1",
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, { sessionId: "sess-rl-1", error: "usage limit exceeded" })
      )
    );
    expect(graph.getState().rateLimitHitBySession["sess-rl-1"]).toBeTruthy();

    await graph.dispatcher.dispatch({
      kind: "sandbox.profileSetFailover",
      toolId: "claude",
      autoSwitch: true,
    });
    expect(graph.getState().rateLimitHitBySession["sess-rl-1"]?.autoSwitchEnabled).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "sandbox.profileSetActive",
      profileId: "work-backup",
      sessionId: "sess-rl-1",
      resumeAfterSwitch: true,
    });
    const switchReq = sentRequests.find((r) => r.op === ClefOp.SANDBOX_PROFILE_SET_ACTIVE);
    expect(switchReq).toBeTruthy();
    const decodedSwitch = fromBinary(SandboxProfileSetActiveRequestSchema, switchReq!.payload);
    expect(decodedSwitch.sessionId).toBe("sess-rl-1");
    expect(decodedSwitch.resumeAfterSwitch).toBe(true);
    expect(graph.getState().rateLimitHitBySession["sess-rl-1"]).toBeUndefined();

    emitSyncDelta(SyncTopic.SESSIONS, SyncDeltaOp.RATE_LIMIT_HIT, "sess-rl-1", noticePayload);
    expect(graph.getState().rateLimitHitBySession["sess-rl-1"]).toBeTruthy();
    emitSyncDelta(
      SyncTopic.SESSIONS,
      SyncDeltaOp.TURN_COMPLETED,
      "sess-rl-1",
      toBinary(TurnEventSchema, create(TurnEventSchema, { sessionId: "sess-rl-1", error: "" }))
    );
    expect(graph.getState().rateLimitHitBySession["sess-rl-1"]).toBeUndefined();

    emitSyncDelta(SyncTopic.SESSIONS, SyncDeltaOp.RATE_LIMIT_HIT, "sess-rl-1", noticePayload);
    await graph.dispatcher.dispatch({ kind: "rateLimit.dismiss", sessionId: "sess-rl-1" });
    expect(graph.getState().rateLimitHitBySession["sess-rl-1"]).toBeUndefined();

    graph.dispose();
  });

  it("checks tool updates and upgrades CLI via TOOLS_CHECK_UPDATES and TOOLS_UPGRADE", async () => {
    const { graph, sentRequests } = makeMockHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "tools.checkUpdates",
      toolIds: ["claude"],
      forceRefresh: true,
    });
    expect(graph.getState().toolsCheckingUpdates).toBe(false);
    const checkReq = sentRequests.find((r) => r.op === ClefOp.TOOLS_CHECK_UPDATES);
    expect(checkReq).toBeTruthy();
    const decodedCheck = fromBinary(CheckToolUpdatesRequestSchema, checkReq!.payload);
    expect(decodedCheck.forceRefresh).toBe(true);
    expect(decodedCheck.toolIds).toEqual(["claude"]);

    const claudeBefore = graph.getState().tools.find((t) => t.id === "claude");
    expect(claudeBefore?.updateAvailable).toBe(true);
    expect(claudeBefore?.latestVersion).toBe("1.0.12");
    expect(claudeBefore?.upgradeMethod).toBe("homebrew");

    await graph.dispatcher.dispatch({ kind: "tools.upgrade", toolId: "claude" });
    const upgradeReq = sentRequests.find((r) => r.op === ClefOp.TOOLS_UPGRADE);
    expect(upgradeReq).toBeTruthy();
    expect(fromBinary(UpgradeToolRequestSchema, upgradeReq!.payload).toolId).toBe("claude");
    expect(graph.getState().tools.find((t) => t.id === "claude")?.updateAvailable).toBe(false);

    graph.dispose();
  });
});
