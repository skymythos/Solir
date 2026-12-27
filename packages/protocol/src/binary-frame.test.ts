import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  decodeBinaryChunk,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeBinaryChunk,
  encodeBinaryFrame,
  encodeProtoFrame,
  FRAME_KIND,
  RpcRequestSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
} from "./index";

describe("Clef Binary Wire Frame & Protobuf Codec ([u8 kind][u32 len][payload])", () => {
  it("encodes and decodes Protobuf RPC and SYNC frames across split stream chunks", () => {
    const f1 = encodeProtoFrame(FRAME_KIND.RPC_REQ, RpcRequestSchema, {
      reqId: "req-1",
      op: ClefOp.SESSION_SEND,
      idempotencyKey: "idem-1",
      payload: new Uint8Array([1, 2, 3]),
    });
    const f2 = encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
      topic: SyncTopic.SESSIONS,
      epoch: 42n,
      seq: 7n,
      op: SyncDeltaOp.ITEM_DELTA,
      sessionId: "sess-1",
      payload: new TextEncoder().encode("Solir"),
      timestampUnixMs: 1730000000000n,
    });

    const combined = new Uint8Array(f1.length + f2.length);
    combined.set(f1, 0);
    combined.set(f2, f1.length);

    const splitAt = f1.length + 3;
    const part1 = decodeBinaryFramesChunked(combined.slice(0, splitAt));
    expect(part1.frames).toHaveLength(1);
    expect(part1.frames[0]?.kind).toBe(FRAME_KIND.RPC_REQ);
    const decodedReq = decodeProtoFrame(RpcRequestSchema, part1.frames[0]!);
    expect(decodedReq.reqId).toBe("req-1");
    expect(decodedReq.op).toBe(ClefOp.SESSION_SEND);

    const merged = new Uint8Array(part1.remainder.length + (combined.length - splitAt));
    merged.set(part1.remainder, 0);
    merged.set(combined.slice(splitAt), part1.remainder.length);

    const part2 = decodeBinaryFramesChunked(merged);
    expect(part2.frames).toHaveLength(1);
    expect(part2.remainder.byteLength).toBe(0);
    expect(part2.frames[0]?.kind).toBe(FRAME_KIND.SYNC_DELTA);
    const decodedDelta = decodeProtoFrame(SyncDeltaSchema, part2.frames[0]!);
    expect(decodedDelta.epoch).toBe(42n);
    expect(decodedDelta.seq).toBe(7n);
    expect(decodedDelta.sessionId).toBe("sess-1");
  });

  it("encodes and decodes raw binary BLOB/PTY chunks without JSON overhead", () => {
    const raw = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const payload = encodeBinaryChunk("sha256:abc123", raw);
    const frameBytes = encodeBinaryFrame(FRAME_KIND.BLOB_CHUNK, payload);
    const { frames } = decodeBinaryFramesChunked(frameBytes);
    expect(frames).toHaveLength(1);
    const chunk = decodeBinaryChunk(frames[0]!.payload);
    expect(chunk.id).toBe("sha256:abc123");
    expect(Array.from(chunk.bytes)).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });
});
