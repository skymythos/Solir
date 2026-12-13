import type { ApprovalDecision, NativeModules } from "@solir/native-spec";
import {
  ApprovalReplySchema,
  ApprovalRequestSchema,
  BlobFetchRequestSchema,
  BlobFetchResponseSchema,
  ClefOp,
  create,
  decodeBinaryChunk,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeBinaryChunk,
  encodeBinaryFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  RpcRequestSchema,
  RpcResponseSchema,
  StatusCode,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncSnapshotSchema,
  toArrayBuffer,
  toBinary,
  type DecodedBinaryFrame,
  type DescMessage,
  type MessageInitShape,
  type MessageShape,
  type SyncCursor,
  type SyncDelta,
  type SyncSnapshot,
} from "@solir/protocol";
import { CLEF_ERROR_DOMAIN, ClefRpcError } from "./errors";
import { mapRiskLevel, toPbGrantScope } from "./mappers";
import {
  dispatchReverseUserInput,
  type OnUserInputRequest,
  type UserInputReplyPayload,
} from "./reverseUserInput";

export type { UserInputReplyPayload };

interface PendingCall {
  resolve: (bytes: Uint8Array) => void;
  reject: (err: Error) => void;
}

export interface ClefClientCallbacks {
  readonly onSyncDelta: (delta: SyncDelta) => void;
  readonly onSyncSnapshot: (snapshot: SyncSnapshot) => void;
  readonly onPtyChunk?: (chunk: { readonly id: string; readonly bytes: Uint8Array }) => void;
  readonly onUserInputRequest?: OnUserInputRequest;
}

export interface ClefCallSpec<Req extends DescMessage, Res extends DescMessage> {
  readonly op: ClefOp;
  readonly reqSchema: Req;
  readonly reqInit: MessageInitShape<Req>;
  readonly resSchema: Res;
  readonly idempotencyKey?: string;
}

function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(String(err));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export class ClefClient {
  private readonly native: NativeModules;
  private readonly callbacks: ClefClientCallbacks;
  private readonly pending = new Map<string, PendingCall>();
  private readonly blobWaiters = new Map<string, (bytes: Uint8Array) => void>();
  private readonly unsubFrame: () => void;
  private remainder: Uint8Array = new Uint8Array(0);
  private seq = 0;

  constructor(native: NativeModules, callbacks: ClefClientCallbacks) {
    this.native = native;
    this.callbacks = callbacks;
    this.unsubFrame = native.link.onFrame((buf) => this.handleIncomingBuffer(buf));
  }

  async call<Req extends DescMessage, Res extends DescMessage>(
    spec: ClefCallSpec<Req, Res>
  ): Promise<MessageShape<Res>> {
    this.seq += 1;
    const reqId = `creq-${this.seq}`;
    const payload = toBinary(spec.reqSchema, create(spec.reqSchema, spec.reqInit));
    const frame = encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
      reqId,
      op: spec.op,
      idempotencyKey: spec.idempotencyKey ?? "",
      payload,
    });
    const rawResp = await new Promise<Uint8Array>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      void this.native.link.send(toArrayBuffer(frame)).catch((err: unknown) => {
        this.pending.delete(reqId);
        reject(toError(err));
      });
    });
    return fromBinary(spec.resSchema, rawResp);
  }

  async sendSyncHello(cursors: readonly SyncCursor[], clientPlatform: string): Promise<void> {
    const devicePublicKeyHex = await this.native.trust.publicKey().catch(() => "");
    const frame = encodeProtoFrame(FRAME_KIND.SYNC_HELLO, SyncHelloSchema, {
      cursors: [...cursors],
      devicePublicKeyHex,
      clientPlatform,
    });
    await this.native.link.send(toArrayBuffer(frame));
  }

  async sendPtyStdin(sessionId: string, bytes: Uint8Array): Promise<void> {
    const frame = encodeBinaryFrame(FRAME_KIND.PTY_CHUNK, encodeBinaryChunk(sessionId, bytes));
    await this.native.link.send(toArrayBuffer(frame));
  }

  async readBlob(sessionId: string, sha256: string): Promise<Uint8Array> {
    const cacheKey = `solir://blob/${sha256}`;
    const cached = await this.native.cache.get(cacheKey);
    if (cached && cached.byteLength > 0) {
      return new Uint8Array(cached);
    }
    const chunkPromise = new Promise<Uint8Array>((resolve) => {
      this.blobWaiters.set(sha256, resolve);
    });
    await this.call({
      op: ClefOp.BLOB_FETCH,
      reqSchema: BlobFetchRequestSchema,
      reqInit: { sessionId, sha256 },
      resSchema: BlobFetchResponseSchema,
    });
    const bytes = await chunkPromise;
    await this.native.cache.put(cacheKey, toArrayBuffer(bytes));
    return bytes;
  }

  dispose(): void {
    this.unsubFrame();
    for (const [, waiter] of this.pending) {
      waiter.reject(new Error("ClefClient disposed"));
    }
    this.pending.clear();
    this.blobWaiters.clear();
  }

  private handleIncomingBuffer(buf: ArrayBuffer): void {
    const incoming = new Uint8Array(buf);
    const merged = new Uint8Array(this.remainder.byteLength + incoming.byteLength);
    merged.set(this.remainder, 0);
    merged.set(incoming, this.remainder.byteLength);
    const { frames, remainder } = decodeBinaryFramesChunked(merged);
    this.remainder = remainder;
    for (const frame of frames) {
      this.dispatchFrame(frame);
    }
  }

  private dispatchFrame(frame: DecodedBinaryFrame): void {
    const handlers: Readonly<Record<number, (f: DecodedBinaryFrame) => void>> = {
      [FRAME_KIND.RPC_RES]: (f) => this.handleRpcResponse(f),
      [FRAME_KIND.RPC_REQ]: (f) => void this.handleReverseRpcRequest(f),
      [FRAME_KIND.SYNC_DELTA]: (f) =>
        this.callbacks.onSyncDelta(decodeProtoFrame(SyncDeltaSchema, f)),
      [FRAME_KIND.SYNC_SNAPSHOT]: (f) =>
        this.callbacks.onSyncSnapshot(decodeProtoFrame(SyncSnapshotSchema, f)),
      [FRAME_KIND.BLOB_CHUNK]: (f) => this.handleBlobChunk(f),
      [FRAME_KIND.PTY_CHUNK]: (f) => this.handlePtyChunk(f),
    };
    handlers[frame.kind]?.(frame);
  }

  private handleRpcResponse(frame: DecodedBinaryFrame): void {
    const res = decodeProtoFrame(RpcResponseSchema, frame);
    const entry = this.pending.get(res.reqId);
    if (!entry) return;
    this.pending.delete(res.reqId);
    if (!res.ok) {
      entry.reject(new ClefRpcError(res.error));
      return;
    }
    entry.resolve(res.payload);
  }

  private async authorizeReverseApproval(
    ap: MessageShape<typeof ApprovalRequestSchema>
  ): Promise<ApprovalDecision> {
    return this.native.trust.authorize({
      approvalId: ap.approvalId,
      challengeHash: ap.challengeHash,
      nonce: ap.nonce,
      riskLevel: mapRiskLevel(ap.riskLevel),
      textKeyIndex: ap.textKeyIndex,
      textArgs: ap.textArgs,
      targetResource: ap.targetResource,
      impactScope: ap.impactScope,
      allowRememberForProject: ap.allowRememberForProject,
      expiresAtUnix: Number(ap.expiresAtUnix),
    });
  }

  private async handleReverseRpcRequest(frame: DecodedBinaryFrame): Promise<void> {
    const req = decodeProtoFrame(RpcRequestSchema, frame);
    if (req.op === ClefOp.USER_INPUT_REQUEST) {
      await dispatchReverseUserInput(
        this.native,
        req.reqId,
        req.payload,
        this.callbacks.onUserInputRequest
      );
      return;
    }
    if (req.op !== ClefOp.APPROVAL_REQUEST) return;
    try {
      const ap = fromBinary(ApprovalRequestSchema, req.payload);
      const decision = await this.authorizeReverseApproval(ap);
      const replyBytes = toBinary(
        ApprovalReplySchema,
        create(ApprovalReplySchema, {
          approvalId: ap.approvalId,
          grantScope: toPbGrantScope(decision.grantScope),
          publicKeyHex: decision.publicKeyHex,
          signatureHex: decision.signatureHex,
          actor: decision.actor,
          comment: decision.comment ?? "",
        })
      );
      const outFrame = encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId: req.reqId,
        ok: true,
        payload: replyBytes,
      });
      await this.native.link.send(toArrayBuffer(outFrame));
    } catch (err) {
      const errFrame = encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId: req.reqId,
        ok: false,
        error: {
          code: StatusCode.PERMISSION_DENIED,
          reason: "TRUST_DECLINED",
          domain: CLEF_ERROR_DOMAIN,
          i18nKey: "err.trust_declined",
          detail: errorMessage(err),
        },
      });
      await this.native.link.send(toArrayBuffer(errFrame));
    }
  }

  private handleBlobChunk(frame: DecodedBinaryFrame): void {
    const chunk = decodeBinaryChunk(frame.payload);
    const waiter = this.blobWaiters.get(chunk.id);
    if (!waiter) return;
    this.blobWaiters.delete(chunk.id);
    waiter(chunk.bytes);
  }

  private handlePtyChunk(frame: DecodedBinaryFrame): void {
    this.callbacks.onPtyChunk?.(decodeBinaryChunk(frame.payload));
  }
}
