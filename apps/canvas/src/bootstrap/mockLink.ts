// DEV/DEMO ONLY — 100% tree-shaken out of production `build:embed` via `@solir/dev-mock-link` alias.
import type { LinkModule } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  CreateSessionRequestSchema,
  SessionSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ReplayCompletePayloadSchema,
  SyncHelloSchema,
  type RpcRequest,
  type SyncHello,
  PbStreamBlockKind,
  PbStreamBlockRole,
  PermissionMode,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxDriverKind,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  TurnEventSchema,
} from "@solir/protocol";

const MOCK_DAEMON_PUBLIC_KEY = "de".repeat(32);

function buildMockBootstrapBytes(): Uint8Array {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      daemonPublicKeyHex: MOCK_DAEMON_PUBLIC_KEY,
      permissionMode: PermissionMode.STANDARD,
      sandbox: {
        rootPath: "~/Library/Application Support/Solir/sandbox",
        driver: SandboxDriverKind.OS_NATIVE,
        activeProfileId: "default",
        profiles: [{ id: "default", name: "Default", homePath: "~/.solir/sandbox/home" }],
      },
    })
  );
}

type Emit = (bytes: Uint8Array) => void;

function reply(emit: Emit, reqId: string, payload: Uint8Array) {
  emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
}

function acknowledgeReplay(emit: Emit, hello: SyncHello) {
  for (const { topic, lastSeq } of hello.cursors) {
    const payload = toBinary(
      ReplayCompletePayloadSchema,
      create(ReplayCompletePayloadSchema, { topic, epoch: 1n, lastSeq })
    );
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic,
        epoch: 1n,
        seq: lastSeq,
        op: SyncDeltaOp.REPLAY_COMPLETE,
        payload,
      })
    );
  }
}

function handleMockSend(req: RpcRequest, emit: Emit, nextSeq: () => bigint) {
  const input = fromBinary(SendPromptRequestSchema, req.payload);
  const { sessionId } = input;
  const runId = `demo-run-${req.reqId}`;
  const userEventSeq = nextSeq();
  reply(
    emit,
    req.reqId,
    toBinary(SendPromptResponseSchema, create(SendPromptResponseSchema, { runId, userEventSeq }))
  );
  const push = (op: SyncDeltaOp, seq: bigint, payload: Uint8Array) => {
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq,
        op,
        sessionId,
        payload,
        timestampUnixMs: BigInt(Date.now()),
      })
    );
  };
  const turn = toBinary(TurnEventSchema, create(TurnEventSchema, { sessionId, runId }));
  push(SyncDeltaOp.TURN_STARTED, userEventSeq, turn);
  const block = create(StreamBlockSchema, {
    id: `blk-a-${runId}`,
    sessionId,
    role: PbStreamBlockRole.ASSISTANT,
    kind: PbStreamBlockKind.TEXT,
    toolId: input.toolId,
    content: `Clef dev preview received: "${input.prompt}"`,
    createdAt: new Date().toISOString(),
  });
  push(SyncDeltaOp.ITEM_COMPLETED, nextSeq(), toBinary(StreamBlockSchema, block));
  push(SyncDeltaOp.TURN_COMPLETED, nextSeq(), turn);
}

export function createMockClefLink(): LinkModule {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  let seq = 0n;
  let sessions = 0;
  const emit: Emit = (bytes) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };
  const handleRequest = (req: RpcRequest) => {
    if (req.op === ClefOp.SESSION_BOOTSTRAP)
      return reply(emit, req.reqId, buildMockBootstrapBytes());
    if (req.op === ClefOp.SESSION_SEND) return handleMockSend(req, emit, () => ++seq);
    if (req.op !== ClefOp.SESSION_CREATE) return reply(emit, req.reqId, new Uint8Array(0));
    const input = fromBinary(CreateSessionRequestSchema, req.payload);
    const session = create(SessionSchema, {
      id: `demo-session-${++sessions}`,
      title: input.title || "New session",
      toolId: input.toolId,
      projectId: input.projectId,
      model: input.model,
      effort: input.effort,
      epoch: 1n,
    });
    reply(emit, req.reqId, toBinary(SessionSchema, session));
  };
  return {
    async send(frame) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const item of frames) {
        if (item.kind === FRAME_KIND.SYNC_HELLO)
          acknowledgeReplay(emit, decodeProtoFrame(SyncHelloSchema, item));
        if (item.kind === FRAME_KIND.RPC_REQ)
          handleRequest(decodeProtoFrame(RpcRequestSchema, item));
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
