// Clef Binary Wire Frame Codec:
// [u8 kind][u32 big-endian length][payload]
// 100% wire-compatible with Go `internal/bus/bus.go` & `internal/clef/gateway.go`.
import {
  create,
  fromBinary,
  toBinary,
  type DescMessage,
  type MessageInitShape,
  type MessageShape,
} from "@bufbuild/protobuf";

const maximumFrameIdBytes = 0xffff;

export const FRAME_KIND = {
  HEARTBEAT: 0x05,
  RPC_REQ: 0x10,
  RPC_RES: 0x11,
  SYNC_HELLO: 0x20,
  SYNC_DELTA: 0x21,
  SYNC_SNAPSHOT: 0x22,
  BLOB_CHUNK: 0x30,
  PTY_CHUNK: 0x31,
} as const;

export type BinaryFrameKind = (typeof FRAME_KIND)[keyof typeof FRAME_KIND];

export interface DecodedBinaryFrame {
  readonly kind: number;
  readonly payload: Uint8Array;
}

export interface BinaryChunk {
  readonly id: string;
  readonly bytes: Uint8Array;
}

const HEADER_BYTES = 5;
const CHUNK_ID_LEN_BYTES = 2;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

export function encodeBinaryFrame(kind: number, payload: Uint8Array): Uint8Array {
  if (payload.byteLength > MAX_FRAME_BYTES) {
    throw new Error(`Binary frame payload exceeds max ${MAX_FRAME_BYTES} bytes`);
  }
  const out = new Uint8Array(HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, kind & 0xff);
  view.setUint32(1, payload.byteLength, false);
  out.set(payload, HEADER_BYTES);
  return out;
}

export function decodeBinaryFramesChunked(buffer: Uint8Array): {
  frames: DecodedBinaryFrame[];
  remainder: Uint8Array;
} {
  const frames: DecodedBinaryFrame[] = [];
  let offset = 0;

  while (buffer.byteLength - offset >= HEADER_BYTES) {
    const view = new DataView(buffer.buffer, buffer.byteOffset + offset, HEADER_BYTES);
    const kind = view.getUint8(0);
    const length = view.getUint32(1, false);
    if (length > MAX_FRAME_BYTES) {
      throw new Error(`Binary frame length ${length} exceeds max ${MAX_FRAME_BYTES}`);
    }
    if (buffer.byteLength - offset < HEADER_BYTES + length) {
      break;
    }
    const start = offset + HEADER_BYTES;
    frames.push({
      kind,
      payload: buffer.slice(start, start + length),
    });
    offset = start + length;
  }

  return {
    frames,
    remainder: buffer.slice(offset),
  };
}

export function encodeProtoFrame<Desc extends DescMessage>(
  kind: BinaryFrameKind,
  schema: Desc,
  init?: MessageInitShape<Desc>
): Uint8Array {
  const msg = create(schema, init);
  return encodeBinaryFrame(kind, toBinary(schema, msg));
}

export function decodeProtoFrame<Desc extends DescMessage>(
  schema: Desc,
  frame: DecodedBinaryFrame
): MessageShape<Desc> {
  return fromBinary(schema, frame.payload);
}

export function encodeBinaryChunk(id: string, bytes: Uint8Array): Uint8Array {
  const idBytes = textEncoder.encode(id);
  if (idBytes.byteLength > maximumFrameIdBytes) {
    throw new Error(`Binary chunk id exceeds 65535 bytes`);
  }
  const out = new Uint8Array(CHUNK_ID_LEN_BYTES + idBytes.byteLength + bytes.byteLength);
  const view = new DataView(out.buffer);
  view.setUint16(0, idBytes.byteLength, false);
  out.set(idBytes, CHUNK_ID_LEN_BYTES);
  out.set(bytes, CHUNK_ID_LEN_BYTES + idBytes.byteLength);
  return out;
}

export function decodeBinaryChunk(payload: Uint8Array): BinaryChunk {
  if (payload.byteLength < CHUNK_ID_LEN_BYTES) {
    throw new Error("Binary chunk truncated before id length");
  }
  const view = new DataView(payload.buffer, payload.byteOffset, CHUNK_ID_LEN_BYTES);
  const idLen = view.getUint16(0, false);
  if (payload.byteLength < CHUNK_ID_LEN_BYTES + idLen) {
    throw new Error("Binary chunk truncated inside id");
  }
  const id = textDecoder.decode(payload.subarray(CHUNK_ID_LEN_BYTES, CHUNK_ID_LEN_BYTES + idLen));
  const bytes = payload.slice(CHUNK_ID_LEN_BYTES + idLen);
  return { id, bytes };
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
