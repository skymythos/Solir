import { describe, expect, it } from "vitest";
import {
  AttentionAckRequestSchema,
  AttentionAckResponseSchema,
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectDiffResponseSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  SshHostConnectRequestSchema,
  SshHostDeleteRequestSchema,
  SshHostDeleteResponseSchema,
  SshHostDisconnectRequestSchema,
  SshHostProfileSchema,
  SshHostsListResponseSchema,
  SshHostUpsertRequestSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  type DictationDictionaryEntry,
  type RpcRequest,
  type SyncHello,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  applyDictationDictionary,
  createObjectGraph,
  parseExternalAppIntent,
  parseIntentAtBoundary,
} from "./index";

type RpcResponder = (req: RpcRequest) => Uint8Array | null;

function createRemoteDelightHarness(customHandler?: RpcResponder) {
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

  const emitSyncDelta = (
    op: SyncDeltaOp,
    payload: Uint8Array,
    opts?: { readonly topic?: SyncTopic; readonly seq?: bigint; readonly sessionId?: string }
  ) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: opts?.topic ?? SyncTopic.REMOTE,
        epoch: 1n,
        seq: opts?.seq ?? 0n,
        op,
        sessionId: opts?.sessionId ?? "",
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
          sessions: [
            { id: "sess-1", title: "Main", projectId: "proj-1", toolId: "claude" },
            { id: "sess-2", title: "Background", projectId: "proj-1", toolId: "claude" },
            { id: "sess-3", title: "Mobile Sync", projectId: "proj-1", toolId: "claude" },
          ],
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
    [ClefOp.SESSION_SEND]: () =>
      toBinary(SendPromptResponseSchema, create(SendPromptResponseSchema, { userEventSeq: 10n })),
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
        const customPayload = customHandler?.(req) ?? null;
        if (customPayload !== null) {
          replyOk(req.reqId, customPayload);
          continue;
        }
        const fallback = defaultRpcHandlers[req.op]?.(req) ?? null;
        if (fallback !== null) {
          replyOk(req.reqId, fallback);
        }
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };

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
    hostUI: {
      setColorScheme: () => {},
      copyToClipboard: async () => {},
      notify: () => {},
    },
    link,
    secureStorage: {
      hasKey: async () => false,
      setSecret: async () => {},
      deleteSecret: async () => {},
    },
    trust: {
      publicKey: async () => "pub-stage-d",
      authorize: async () => ({
        grantScope: "once",
        publicKeyHex: "pub-stage-d",
        signatureHex: "sig-stage-d",
        actor: "tester",
      }),
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: true,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { native, capabilities, sentRequests, sentHellos, emitSyncDelta, emitReplayComplete };
}

describe("Stage D remote SSH, attention dismissal, detached windows, annotations, appshots & dictation", () => {
  it("parses and validates all Stage D external and boundary intents", () => {
    expect(parseExternalAppIntent({ kind: "ssh.refresh" })).toEqual({ kind: "ssh.refresh" });
    expect(
      parseExternalAppIntent({
        kind: "ssh.upsert",
        name: "build-box",
        host: "10.0.0.42",
        port: 2222,
        username: "ops",
        fidoResidentAuth: true,
        strictKnownHosts: true,
      })
    ).toEqual({
      kind: "ssh.upsert",
      id: undefined,
      name: "build-box",
      host: "10.0.0.42",
      port: 2222,
      username: "ops",
      identityPath: undefined,
      fidoResidentAuth: true,
      strictKnownHosts: true,
      knownHostsPath: undefined,
      remoteSocketPath: undefined,
    });
    expect(parseExternalAppIntent({ kind: "ssh.delete", hostId: "h-1" })).toEqual({
      kind: "ssh.delete",
      hostId: "h-1",
    });
    expect(parseExternalAppIntent({ kind: "ssh.connect", hostId: "h-1" })).toEqual({
      kind: "ssh.connect",
      hostId: "h-1",
    });
    expect(parseExternalAppIntent({ kind: "ssh.disconnect", hostId: "h-1" })).toEqual({
      kind: "ssh.disconnect",
      hostId: "h-1",
    });
    expect(
      parseExternalAppIntent({
        kind: "window.detachTab",
        tabId: "tab-diff-1",
        tabKind: "diff",
        title: "Diff Review",
      })
    ).toEqual({
      kind: "window.detachTab",
      tabId: "tab-diff-1",
      tabKind: "diff",
      title: "Diff Review",
    });
    expect(parseExternalAppIntent({ kind: "window.restoreTab", tabId: "tab-diff-1" })).toEqual({
      kind: "window.restoreTab",
      tabId: "tab-diff-1",
    });
    expect(
      parseExternalAppIntent({ kind: "window.markDetachedClosed", tabId: "tab-diff-1" })
    ).toEqual({
      kind: "window.markDetachedClosed",
      tabId: "tab-diff-1",
    });
    expect(
      parseExternalAppIntent({
        kind: "annotation.add",
        source: "pdf",
        targetPath: "docs/spec.pdf",
        location: "page 4",
        excerpt: "zero cloud relay",
        comment: "Highlight invariant",
      })
    ).toEqual({
      kind: "annotation.add",
      source: "pdf",
      targetPath: "docs/spec.pdf",
      location: "page 4",
      excerpt: "zero cloud relay",
      comment: "Highlight invariant",
    });
    expect(parseExternalAppIntent({ kind: "annotation.remove", annotationId: "a-1" })).toEqual({
      kind: "annotation.remove",
      annotationId: "a-1",
    });
    expect(parseExternalAppIntent({ kind: "annotation.clear" })).toEqual({
      kind: "annotation.clear",
    });
    expect(parseExternalAppIntent({ kind: "annotation.deliverAll" })).toEqual({
      kind: "annotation.deliverAll",
    });
    expect(parseExternalAppIntent({ kind: "appshot.setMode", mode: "ax_tree" })).toEqual({
      kind: "appshot.setMode",
      mode: "ax_tree",
    });
    expect(
      parseExternalAppIntent({
        kind: "appshot.recordCapture",
        windowTitle: "Terminal",
        appName: "Ghostty",
        mode: "both",
        screenshotDataUrl: "data:image/png;base64,AAAA",
        axTreeText: "AXWindow -> AXTextArea",
      })
    ).toEqual({
      kind: "appshot.recordCapture",
      windowTitle: "Terminal",
      appName: "Ghostty",
      mode: "both",
      screenshotDataUrl: "data:image/png;base64,AAAA",
      axTreeText: "AXWindow -> AXTextArea",
    });
    expect(parseExternalAppIntent({ kind: "appshot.attachToComposer" })).toEqual({
      kind: "appshot.attachToComposer",
    });
    expect(parseExternalAppIntent({ kind: "appshot.clear" })).toEqual({
      kind: "appshot.clear",
    });
    expect(parseExternalAppIntent({ kind: "dictation.setActive", active: true })).toEqual({
      kind: "dictation.setActive",
      active: true,
    });
    expect(
      parseExternalAppIntent({
        kind: "dictation.setDictionary",
        entries: [{ spoken: "g rpc", replacement: "gRPC" }],
      })
    ).toEqual({
      kind: "dictation.setDictionary",
      entries: [{ spoken: "g rpc", replacement: "gRPC" }],
    });
    expect(
      parseExternalAppIntent({ kind: "dictation.applyTranscript", transcript: "fix solar" })
    ).toEqual({
      kind: "dictation.applyTranscript",
      transcript: "fix solar",
    });

    expect(() =>
      parseExternalAppIntent({
        kind: "annotation.add",
        source: "unknown",
        targetPath: "a.md",
        location: "L1",
        excerpt: "",
        comment: "x",
      })
    ).toThrow(/L0 intent parse error/);
    expect(() => parseExternalAppIntent({ kind: "appshot.setMode", mode: "invalid" })).toThrow(
      /L0 intent parse error/
    );
    expect(() =>
      parseExternalAppIntent({
        kind: "window.detachTab",
        tabId: "t1",
        kind2: "diff",
        title: "Missing tabKind",
      })
    ).toThrow(/L0 intent parse error/);
    expect(() =>
      parseExternalAppIntent({
        kind: "dictation.setDictionary",
        entries: [{ spoken: 123, replacement: "x" }],
      })
    ).toThrow(/L0 intent parse error/);

    const defaultSsh = parseIntentAtBoundary({
      kind: "ssh.upsert",
      name: "  prod-box  ",
      host: "  10.0.0.5  ",
      username: "  alice ",
    });
    expect(defaultSsh.ok).toBe(true);
    if (defaultSsh.ok && defaultSsh.intent.kind === "ssh.upsert") {
      expect(defaultSsh.intent.port).toBe(22);
      expect(defaultSsh.intent.strictKnownHosts).toBe(true);
      expect(defaultSsh.intent.fidoResidentAuth).toBe(false);
      expect(defaultSsh.intent.remoteSocketPath).toBe("~/.solir/solird.sock");
    }

    const badPort = parseIntentAtBoundary({
      kind: "ssh.upsert",
      name: "box",
      host: "10.0.0.5",
      username: "alice",
      port: 70000,
    });
    expect(badPort.ok).toBe(false);

    const dedupDict = parseIntentAtBoundary({
      kind: "dictation.setDictionary",
      entries: [
        { spoken: "  solar ", replacement: "Solir" },
        { spoken: "SOLAR", replacement: "solir" },
        { spoken: "  ", replacement: "ignored" },
      ],
    });
    expect(dedupDict.ok).toBe(true);
    if (dedupDict.ok && dedupDict.intent.kind === "dictation.setDictionary") {
      expect(dedupDict.intent.entries).toEqual([{ spoken: "SOLAR", replacement: "solir" }]);
    }
  });

  it("handles direct SSH host list, upsert, connect, disconnect, and delete RPCs", async () => {
    const sshResponders: Readonly<Record<number, RpcResponder>> = {
      [ClefOp.REMOTE_SSH_LIST]: () =>
        toBinary(
          SshHostsListResponseSchema,
          create(SshHostsListResponseSchema, {
            hosts: [
              {
                id: "ssh-1",
                name: "gpu-dev",
                host: "gpu.internal",
                port: 0,
                username: "dev",
                fidoResidentAuth: true,
                strictKnownHosts: true,
                knownHostsPath: "~/.ssh/known_hosts",
                remoteSocketPath: "",
                state: "disconnected",
              },
            ],
          })
        ),
      [ClefOp.REMOTE_SSH_UPSERT]: (req) => {
        const host = fromBinary(SshHostUpsertRequestSchema, req.payload).host!;
        return toBinary(
          SshHostProfileSchema,
          create(SshHostProfileSchema, {
            ...host,
            id: host.id || "ssh-2",
            state: "disconnected",
          })
        );
      },
      [ClefOp.REMOTE_SSH_CONNECT]: (req) => {
        const parsed = fromBinary(SshHostConnectRequestSchema, req.payload);
        return toBinary(
          SshHostProfileSchema,
          create(SshHostProfileSchema, {
            id: parsed.hostId,
            name: "build-box",
            host: "10.0.0.8",
            port: 2222,
            username: "ops",
            fidoResidentAuth: true,
            strictKnownHosts: true,
            remoteSocketPath: "/run/solir/solird.sock",
            localTunnelSocket: "/tmp/solir-ssh-2.sock",
            state: "connected",
            lastConnectedAt: "2026-12-12T18:00:00Z",
          })
        );
      },
      [ClefOp.REMOTE_SSH_DISCONNECT]: (req) => {
        const parsed = fromBinary(SshHostDisconnectRequestSchema, req.payload);
        return toBinary(
          SshHostProfileSchema,
          create(SshHostProfileSchema, {
            id: parsed.hostId,
            name: "build-box",
            host: "10.0.0.8",
            port: 2222,
            username: "ops",
            fidoResidentAuth: true,
            strictKnownHosts: true,
            remoteSocketPath: "/run/solir/solird.sock",
            state: "disconnected",
          })
        );
      },
      [ClefOp.REMOTE_SSH_DELETE]: (req) => {
        const parsed = fromBinary(SshHostDeleteRequestSchema, req.payload);
        return toBinary(
          SshHostDeleteResponseSchema,
          create(SshHostDeleteResponseSchema, { hostId: parsed.hostId, deleted: true })
        );
      },
    };
    const env = createRemoteDelightHarness((req) => sshResponders[req.op]?.(req) ?? null);

    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "ssh.refresh" });
    expect(graph.getState().sshHosts).toHaveLength(1);
    expect(graph.getState().sshHosts[0]?.port).toBe(22);
    expect(graph.getState().sshHosts[0]?.remoteSocketPath).toBe("~/.solir/solird.sock");

    await graph.dispatcher.dispatch({
      kind: "ssh.upsert",
      name: "build-box",
      host: "10.0.0.8",
      port: 2222,
      username: "ops",
      identityPath: "~/.ssh/id_ed25519_sk",
      fidoResidentAuth: true,
      strictKnownHosts: true,
      knownHostsPath: "~/.ssh/known_hosts",
      remoteSocketPath: "/run/solir/solird.sock",
    });
    expect(graph.getState().sshHosts).toHaveLength(2);
    expect(graph.getState().sshHosts[1]?.fidoResidentAuth).toBe(true);

    await graph.dispatcher.dispatch({ kind: "ssh.connect", hostId: "ssh-2" });
    const connected = graph.getState().sshHosts.find((h) => h.id === "ssh-2");
    expect(connected?.state).toBe("connected");
    expect(connected?.localTunnelSocket).toBe("/tmp/solir-ssh-2.sock");
    expect(connected?.lastConnectedAt).toBe("2026-12-12T18:00:00Z");

    await graph.dispatcher.dispatch({ kind: "ssh.disconnect", hostId: "ssh-2" });
    expect(graph.getState().sshHosts.find((h) => h.id === "ssh-2")?.state).toBe("disconnected");

    await graph.dispatcher.dispatch({ kind: "ssh.delete", hostId: "ssh-2" });
    expect(graph.getState().sshHosts.map((h) => h.id)).toEqual(["ssh-1"]);

    graph.dispose();
  });

  it("fires cross-device ATTENTION_ACK and reduces SyncTopic.REMOTE SSH & monotonic attention dismissal deltas", async () => {
    const env = createRemoteDelightHarness((req) => {
      if (req.op === ClefOp.ATTENTION_ACK) {
        const parsed = fromBinary(AttentionAckRequestSchema, req.payload);
        return toBinary(
          AttentionAckResponseSchema,
          create(AttentionAckResponseSchema, {
            sessionId: parsed.sessionId,
            dismissedAtUnixMs: 4200n,
          })
        );
      }
      return null;
    });

    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const subscribedTopics = env.sentHellos[0]?.cursors.map((c) => c.topic) ?? [];
    expect(subscribedTopics).toContain(SyncTopic.REMOTE);

    env.emitReplayComplete(SyncTopic.REMOTE, 0n);

    const bgBlock = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-bg-sess2",
        sessionId: "sess-2",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        content: "Needs review",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.ITEM_STARTED, bgBlock, {
      topic: SyncTopic.UNSPECIFIED,
      sessionId: "sess-2",
    });
    expect(graph.getState().unreadBySession["sess-2"]).toBe(1);

    await graph.dispatcher.dispatch({ kind: "attention.ackSession", sessionId: "sess-2" });
    expect(graph.getState().unreadBySession["sess-2"]).toBeUndefined();
    const ackReq = env.sentRequests.find((r) => r.op === ClefOp.ATTENTION_ACK);
    expect(ackReq).toBeDefined();
    expect(fromBinary(AttentionAckRequestSchema, ackReq!.payload).sessionId).toBe("sess-2");
    await Promise.resolve();
    expect(graph.getState().dismissedAttentionAtMs["sess-2"]).toBe(4200);

    const bgBlock3 = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-bg-sess3",
        sessionId: "sess-3",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        content: "Waiting on phone",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.ITEM_STARTED, bgBlock3, {
      topic: SyncTopic.UNSPECIFIED,
      sessionId: "sess-3",
    });
    expect(graph.getState().unreadBySession["sess-3"]).toBe(1);

    env.emitSyncDelta(
      SyncDeltaOp.ATTENTION_DISMISSED,
      toBinary(
        AttentionAckResponseSchema,
        create(AttentionAckResponseSchema, { sessionId: "sess-3", dismissedAtUnixMs: 5000n })
      ),
      { topic: SyncTopic.REMOTE, seq: 1n, sessionId: "sess-3" }
    );
    expect(graph.getState().unreadBySession["sess-3"]).toBeUndefined();
    expect(graph.getState().dismissedAttentionAtMs["sess-3"]).toBe(5000);

    const newerBgBlock3 = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-bg-sess3-new",
        sessionId: "sess-3",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        content: "New message after dismissal",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.ITEM_STARTED, newerBgBlock3, {
      topic: SyncTopic.UNSPECIFIED,
      sessionId: "sess-3",
    });
    expect(graph.getState().unreadBySession["sess-3"]).toBe(1);

    env.emitSyncDelta(
      SyncDeltaOp.ATTENTION_DISMISSED,
      toBinary(
        AttentionAckResponseSchema,
        create(AttentionAckResponseSchema, { sessionId: "sess-3", dismissedAtUnixMs: 3000n })
      ),
      { topic: SyncTopic.REMOTE, seq: 2n, sessionId: "sess-3" }
    );
    expect(graph.getState().dismissedAttentionAtMs["sess-3"]).toBe(5000);
    expect(graph.getState().unreadBySession["sess-3"]).toBe(1);

    env.emitSyncDelta(
      SyncDeltaOp.ATTENTION_DISMISSED,
      toBinary(
        AttentionAckResponseSchema,
        create(AttentionAckResponseSchema, { sessionId: "sess-3", dismissedAtUnixMs: 9000n })
      ),
      { topic: SyncTopic.REMOTE, seq: 3n, sessionId: "sess-3" }
    );
    expect(graph.getState().dismissedAttentionAtMs["sess-3"]).toBe(9000);
    expect(graph.getState().unreadBySession["sess-3"]).toBeUndefined();

    env.emitSyncDelta(
      SyncDeltaOp.REMOTE_SSH_UPDATED,
      toBinary(
        SshHostsListResponseSchema,
        create(SshHostsListResponseSchema, {
          hosts: [
            {
              id: "ssh-sync-1",
              name: "edge-node",
              host: "edge.lan",
              port: 22,
              username: "solir",
              strictKnownHosts: true,
              remoteSocketPath: "~/.solir/solird.sock",
              state: "connected",
            },
          ],
        })
      ),
      { topic: SyncTopic.REMOTE, seq: 4n }
    );
    expect(graph.getState().sshHosts).toHaveLength(1);
    expect(graph.getState().sshHosts[0]?.id).toBe("ssh-sync-1");
    expect(graph.getState().sshHosts[0]?.state).toBe("connected");

    graph.dispose();
  });

  it("manages detached tab state transitions for detach, restore, and external close", async () => {
    const env = createRemoteDelightHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "window.detachTab",
      tabId: "tab-terminal-1",
      tabKind: "terminal",
      title: "Build Terminal",
    });
    await graph.dispatcher.dispatch({
      kind: "window.detachTab",
      tabId: "tab-terminal-1",
      tabKind: "terminal",
      title: "Build Terminal",
    });
    await graph.dispatcher.dispatch({
      kind: "window.detachTab",
      tabId: "tab-diff-2",
      tabKind: "diff",
      title: "Stage D Diff",
    });
    expect(graph.getState().detachedTabIds).toEqual(["tab-terminal-1", "tab-diff-2"]);

    await graph.dispatcher.dispatch({ kind: "window.restoreTab", tabId: "tab-terminal-1" });
    expect(graph.getState().detachedTabIds).toEqual(["tab-diff-2"]);

    await graph.dispatcher.dispatch({ kind: "window.markDetachedClosed", tabId: "tab-diff-2" });
    expect(graph.getState().detachedTabIds).toEqual([]);

    graph.dispose();
  });

  it("collects unified cursor annotations across markdown, pdf, and diff and delivers them in one chat batch", async () => {
    const env = createRemoteDelightHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "annotation.add",
      source: "markdown",
      targetPath: "docs/architecture.md",
      location: "§3.2",
      excerpt: "Zero cloud relay",
      comment: "Clarify FIDO resident key requirement",
    });
    await graph.dispatcher.dispatch({
      kind: "annotation.add",
      source: "pdf",
      targetPath: "specs/protocol.pdf",
      location: "Page 7",
      excerpt: "SyncTopic.REMOTE",
      comment: "Verify monotonic cursor",
    });
    await graph.dispatcher.dispatch({
      kind: "annotation.add",
      source: "diff",
      targetPath: "packages/stave/src/controllers/syncRemoteReducers.ts",
      location: "L25-L30",
      excerpt: "nextDismissedAt < prevDismissedAt",
      comment: "Add unit test for stale delta",
    });
    await graph.dispatcher.dispatch({
      kind: "annotation.add",
      source: "browser",
      targetPath: "https://localhost:3000/settings",
      location: "#ssh-panel",
      excerpt: "Save SSH Host",
      comment: "Temporary note to remove",
    });

    expect(graph.getState().unifiedAnnotations).toHaveLength(4);
    const toRemove = graph.getState().unifiedAnnotations[3]!.id;
    await graph.dispatcher.dispatch({ kind: "annotation.remove", annotationId: toRemove });
    expect(graph.getState().unifiedAnnotations).toHaveLength(3);

    await graph.dispatcher.dispatch({ kind: "annotation.deliverAll" });
    expect(graph.getState().unifiedAnnotations).toEqual([]);

    const sendReq = env.sentRequests.find((r) => r.op === ClefOp.SESSION_SEND);
    expect(sendReq).toBeDefined();
    const prompt = fromBinary(SendPromptRequestSchema, sendReq!.payload).prompt;
    expect(prompt).toContain("[Markdown] `docs/architecture.md (§3.2)`");
    expect(prompt).toContain("[PDF] `specs/protocol.pdf (Page 7)`");
    expect(prompt).toContain(
      "[Diff] `packages/stave/src/controllers/syncRemoteReducers.ts (L25-L30)`"
    );
    expect(prompt).not.toContain("Temporary note to remove");

    await graph.dispatcher.dispatch({
      kind: "annotation.add",
      source: "markdown",
      targetPath: "README.md",
      location: "L1",
      excerpt: "",
      comment: "Clear me",
    });
    expect(graph.getState().unifiedAnnotations).toHaveLength(1);
    await graph.dispatcher.dispatch({ kind: "annotation.clear" });
    expect(graph.getState().unifiedAnnotations).toEqual([]);

    graph.dispose();
  });

  it("handles appshot mode switching, capture recording, structured composer attachment, and clearing", async () => {
    const env = createRemoteDelightHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    expect(graph.getState().appshotMode).toBe("both");
    expect(graph.getState().latestAppshot).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "appshot.recordCapture",
      windowTitle: "Solir — Settings",
      appName: "Solir",
      mode: "both",
      screenshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      axTreeText: "AXWindow(Solir) > AXButton(Save SSH Host)",
    });
    const captured = graph.getState().latestAppshot;
    expect(captured).not.toBeNull();

    await graph.dispatcher.dispatch({ kind: "appshot.attachToComposer" });
    expect(graph.getState().composerDraftNonce).toBe(1);
    expect(graph.getState().composerDraftSeed).toContain("[Appshot: Solir — Solir — Settings]");
    expect(graph.getState().composerDraftSeed).toContain(`Screenshot: appshot://${captured!.id}`);
    expect(graph.getState().composerDraftSeed).not.toContain("iVBORw0KGgo=");
    expect(graph.getState().composerDraftSeed).toContain("AXButton(Save SSH Host)");

    await graph.dispatcher.dispatch({ kind: "appshot.setMode", mode: "ax_tree" });
    expect(graph.getState().appshotMode).toBe("ax_tree");
    const axGraph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await axGraph.dispatcher.dispatch({
      kind: "appshot.recordCapture",
      windowTitle: "Solir — Settings",
      appName: "Solir",
      mode: "ax_tree",
      screenshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      axTreeText: "AXWindow(Solir) > AXButton(Save SSH Host)",
    });
    await axGraph.dispatcher.dispatch({ kind: "appshot.attachToComposer" });
    expect(axGraph.getState().composerDraftSeed).toContain("Mode: ax_tree");
    expect(axGraph.getState().composerDraftSeed).toContain("AXButton(Save SSH Host)");
    expect(axGraph.getState().composerDraftSeed).not.toContain("Screenshot: appshot://");
    axGraph.dispose();

    const shotGraph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await shotGraph.dispatcher.dispatch({
      kind: "appshot.recordCapture",
      windowTitle: "Solir — Settings",
      appName: "Solir",
      mode: "screenshot",
      screenshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      axTreeText: "AXWindow(Solir) > AXButton(Save SSH Host)",
    });
    const shotCapture = shotGraph.getState().latestAppshot;
    await shotGraph.dispatcher.dispatch({ kind: "appshot.attachToComposer" });
    expect(shotGraph.getState().composerDraftSeed).toContain(
      `Screenshot: appshot://${shotCapture!.id}`
    );
    expect(shotGraph.getState().composerDraftSeed).not.toContain("AXButton(Save SSH Host)");
    shotGraph.dispose();

    await graph.dispatcher.dispatch({ kind: "appshot.clear" });
    expect(graph.getState().latestAppshot).toBeNull();

    graph.dispose();
  });

  it("applies offline dictation dictionary substitutions deterministically and seeds the composer draft", async () => {
    const env = createRemoteDelightHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    const defaultTerms = graph.getState().dictationDictionary.map((e) => e.replacement);
    expect(defaultTerms).toEqual(["solir", "protobuf", "worktree", "clef"]);

    expect(
      applyDictationDictionary(
        "Update Solar proto buff and Cleft in this work tree without touching solarium or clefts",
        graph.getState().dictationDictionary
      )
    ).toBe("Update solir protobuf and clef in this worktree without touching solarium or clefts");

    expect(
      applyDictationDictionary("compile c++ with proto buff schema and proto buff", [
        { spoken: "proto buff", replacement: "protobuf" },
        { spoken: "proto buff schema", replacement: "ProtobufSchema" },
        { spoken: "c++", replacement: "C++23" },
      ])
    ).toBe("compile C++23 with ProtobufSchema and protobuf");

    expect(
      applyDictationDictionary("foo bar", [
        { spoken: "foo", replacement: "bar" },
        { spoken: "bar", replacement: "baz" },
      ])
    ).toBe("bar baz");

    await graph.dispatcher.dispatch({ kind: "dictation.setActive", active: true });
    expect(graph.getState().dictationActive).toBe(true);

    const customEntries: readonly DictationDictionaryEntry[] = [
      ...graph.getState().dictationDictionary,
      { spoken: "stave store", replacement: "StaveStore" },
    ];
    await graph.dispatcher.dispatch({ kind: "dictation.setDictionary", entries: customEntries });
    expect(graph.getState().dictationDictionary).toHaveLength(5);

    await graph.dispatcher.dispatch({
      kind: "dictation.applyTranscript",
      transcript: "Inspect solar cleft inside stave store",
    });
    expect(graph.getState().dictationLastTranscript).toBe("Inspect solir clef inside StaveStore");
    expect(graph.getState().composerDraftSeed).toBe("Inspect solir clef inside StaveStore");
    expect(graph.getState().composerDraftNonce).toBe(1);

    await graph.dispatcher.dispatch({
      kind: "dictation.applyTranscript",
      transcript: "and verify work tree proto buff",
    });
    expect(graph.getState().dictationLastTranscript).toBe("and verify worktree protobuf");
    expect(graph.getState().composerDraftSeed).toBe(
      "Inspect solir clef inside StaveStore and verify worktree protobuf"
    );
    expect(graph.getState().composerDraftNonce).toBe(2);

    await graph.dispatcher.dispatch({ kind: "dictation.setActive", active: false });
    expect(graph.getState().dictationActive).toBe(false);

    graph.dispose();
  });
});
