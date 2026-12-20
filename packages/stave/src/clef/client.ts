import { HandleLRUCache } from "../cache/lru";
import { authorizeReverseApproval, startApproval } from "./reverseApproval";
import type { NativeModules } from "@solir/native-spec";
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
import { CLEF_ERROR_DOMAIN, ClefRpcError, toError } from "./errors";
import { toPbGrantScope } from "./mappers";
import {
  dispatchReverseUserInput,
  type OnUserInputRequest,
  type UserInputReplyPayload,
} from "./reverseUserInput";

export type { UserInputReplyPayload };

interface PendingCall {
  readonly onChunk?: (chunk: Uint8Array) => void;
  resolve: (bytes: Uint8Array) => void;
  reject: (err: Error) => void;
}

export interface ClefClientCallbacks {
  readonly onClosed?: () => void;
  readonly secondaryWindow?: boolean;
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
  readonly timeoutMs?: number;
}

export class ClefClient {
  private readonly pending = new Map<string, PendingCall>();
  private readonly cache = new HandleLRUCache();
  private readonly approvals = new Map<string, { reqId: string; expires: number }>();
  private readonly unsubFrame: () => void;
  private remainder: Uint8Array = new Uint8Array(0);
  private readonly windowId = globalThis.crypto.randomUUID();
  private seq = 0;
  private closed = false;

  constructor(
    private readonly native: NativeModules,
    private readonly callbacks: ClefClientCallbacks
  ) {
    this.unsubFrame = native.link.onFrame(
      (buf) => this.handleIncomingBuffer(buf),
      () => {
        if (this.closed) return;
        this.dispose();
        this.callbacks.onClosed?.();
      }
    );
  }

  async call<Req extends DescMessage, Res extends DescMessage>(
    spec: ClefCallSpec<Req, Res>,
    onChunk?: PendingCall["onChunk"]
  ): Promise<MessageShape<Res>> {
    if (this.closed) throw new Error("Local service disconnected");
    this.seq += 1;
    const reqId = `creq-${this.windowId}-${this.seq}`;
    const payload = toBinary(spec.reqSchema, create(spec.reqSchema, spec.reqInit));
    const frame = encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
      reqId,
      op: spec.op,
      idempotencyKey: spec.idempotencyKey ?? "",
      payload,
    });
    const response = new Promise<Uint8Array>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject, onChunk });
      void this.native.link.send(toArrayBuffer(frame)).catch((err: unknown) => {
        this.pending.delete(reqId);
        reject(toError(err));
      });
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (spec.timeoutMs)
      timer = setTimeout(() => {
        const pending = this.pending.get(reqId);
        this.pending.delete(reqId);
        pending?.reject(new Error("No confirmation received. Recheck the status."));
      }, spec.timeoutMs);
    try {
      return fromBinary(spec.resSchema, await response);
    } finally {
      clearTimeout(timer);
    }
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
    const cacheKey = `solir://attachments/${sessionId}/${sha256}`;
    const hit = this.cache.get(cacheKey);
    if (hit) return new Uint8Array(hit);
    const cached = await this.native.cache.get(cacheKey);
    if (cached && cached.byteLength > 0) {
      this.cache.put(cacheKey, cached);
      return new Uint8Array(cached);
    }
    let bytes: Uint8Array | undefined;
    const response = await this.call(
      {
        op: ClefOp.BLOB_FETCH,
        reqSchema: BlobFetchRequestSchema,
        reqInit: { sessionId, sha256 },
        resSchema: BlobFetchResponseSchema,
      },
      (value) => {
        bytes = value;
      }
    );
    if (!bytes || response.sha256 !== sha256 || Number(response.totalBytes) !== bytes.byteLength)
      throw new Error("Incomplete attachment response");
    const buffer = toArrayBuffer(bytes);
    this.cache.put(cacheKey, buffer);
    await this.native.cache.put(cacheKey, buffer);
    return bytes;
  }

  async evictBlob(handle: string): Promise<void> {
    this.cache.evict(handle);
    await this.native.cache.evict(handle);
  }

  dispose(): void {
    this.closed = true;
    this.unsubFrame();
    this.approvals.clear();
    for (const waiter of this.pending.values()) waiter.reject(new Error("ClefClient disposed"));
    this.pending.clear();
    this.cache.clear();
  }

  private handleIncomingBuffer(buf: ArrayBuffer): void {
    const incoming = new Uint8Array(buf);
    const merged = new Uint8Array(this.remainder.byteLength + incoming.byteLength);
    merged.set(this.remainder, 0);
    merged.set(incoming, this.remainder.byteLength);
    const { frames, remainder } = decodeBinaryFramesChunked(merged);
    this.remainder = remainder;
    for (const frame of frames) {
      this.handlers[frame.kind]?.(frame);
    }
  }

  private readonly handlers: Readonly<Record<number, (f: DecodedBinaryFrame) => void>> = {
    [FRAME_KIND.RPC_RES]: (f) => this.handleRpcResponse(f),
    [FRAME_KIND.RPC_REQ]: (f) => void this.handleReverseRpcRequest(f),
    [FRAME_KIND.SYNC_DELTA]: (f) =>
      this.callbacks.onSyncDelta(decodeProtoFrame(SyncDeltaSchema, f)),
    [FRAME_KIND.SYNC_SNAPSHOT]: (f) =>
      this.callbacks.onSyncSnapshot(decodeProtoFrame(SyncSnapshotSchema, f)),
    [FRAME_KIND.BLOB_CHUNK]: (f) => this.handleBlobChunk(f),
    [FRAME_KIND.PTY_CHUNK]: (f) => this.callbacks.onPtyChunk?.(decodeBinaryChunk(f.payload)),
  };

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

  private async handleReverseRpcRequest(frame: DecodedBinaryFrame): Promise<void> {
    if (this.callbacks.secondaryWindow) return;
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
      if (!startApproval(this.approvals, req.reqId, ap)) return;
      const decision = await authorizeReverseApproval(this.native, ap);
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
          detail: toError(err).message,
        },
      });
      await this.native.link.send(toArrayBuffer(errFrame));
    }
  }

  private handleBlobChunk(frame: DecodedBinaryFrame): void {
    const chunk = decodeBinaryChunk(frame.payload);
    this.pending.get(chunk.id)?.onChunk?.(chunk.bytes);
  }
}
