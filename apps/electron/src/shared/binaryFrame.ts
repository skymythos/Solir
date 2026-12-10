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

export const HEADER_BYTES = 5;
export const CHUNK_ID_LEN_BYTES = 2;
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const DEFAULT_BATCH_INTERVAL_MS = 16;

export interface DecodedBinaryFrame {
  readonly kind: number;
  readonly payload: Uint8Array;
  readonly rawFrame: Uint8Array;
}

export interface DecodedPtyChunk {
  readonly sessionId: string;
  readonly data: Uint8Array;
}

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
    const frameTotal = HEADER_BYTES + length;
    if (buffer.byteLength - offset < frameTotal) {
      break;
    }
    const payloadStart = offset + HEADER_BYTES;
    const frameEnd = offset + frameTotal;
    frames.push({
      kind,
      payload: buffer.slice(payloadStart, frameEnd),
      rawFrame: buffer.slice(offset, frameEnd),
    });
    offset = frameEnd;
  }

  return {
    frames,
    remainder: buffer.slice(offset),
  };
}

export function encodePtyChunkPayload(sessionId: string, data: Uint8Array): Uint8Array {
  const idBytes = textEncoder.encode(sessionId);
  if (idBytes.byteLength === 0 || idBytes.byteLength > 0xffff) {
    throw new Error("Invalid PTY chunk session id length");
  }
  const out = new Uint8Array(CHUNK_ID_LEN_BYTES + idBytes.byteLength + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint16(0, idBytes.byteLength, false);
  out.set(idBytes, CHUNK_ID_LEN_BYTES);
  out.set(data, CHUNK_ID_LEN_BYTES + idBytes.byteLength);
  return out;
}

export function decodePtyChunkPayload(payload: Uint8Array): DecodedPtyChunk {
  if (payload.byteLength < CHUNK_ID_LEN_BYTES) {
    throw new Error("PTY chunk truncated before session id length");
  }
  const view = new DataView(payload.buffer, payload.byteOffset, CHUNK_ID_LEN_BYTES);
  const idLen = view.getUint16(0, false);
  if (idLen === 0 || payload.byteLength < CHUNK_ID_LEN_BYTES + idLen) {
    throw new Error("PTY chunk truncated inside session id");
  }
  const idEnd = CHUNK_ID_LEN_BYTES + idLen;
  const sessionId = textDecoder.decode(payload.subarray(CHUNK_ID_LEN_BYTES, idEnd));
  const data = payload.slice(idEnd);
  return { sessionId, data };
}

export function encodePtyChunkFrame(sessionId: string, data: Uint8Array): Uint8Array {
  return encodeBinaryFrame(FRAME_KIND.PTY_CHUNK, encodePtyChunkPayload(sessionId, data));
}

export function concatUint8Arrays(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b;
  if (b.byteLength === 0) return a;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

export interface FrameBatchFlushPayload {
  readonly linkFrames: readonly Uint8Array[];
  readonly ptyChunks: readonly DecodedPtyChunk[];
}

export class FrameBatcher {
  private readonly intervalMs: number;
  private readonly onFlush: (batch: FrameBatchFlushPayload) => void;
  private pendingFrames: Uint8Array[] = [];
  private pendingPtyChunks: DecodedPtyChunk[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    onFlush: (batch: FrameBatchFlushPayload) => void,
    intervalMs: number = DEFAULT_BATCH_INTERVAL_MS
  ) {
    this.onFlush = onFlush;
    this.intervalMs = intervalMs;
  }

  push(frame: DecodedBinaryFrame): void {
    if (this.disposed) return;
    this.pendingFrames.push(frame.rawFrame);
    if (frame.kind === FRAME_KIND.PTY_CHUNK) {
      this.tryQueuePtyChunk(frame.payload);
    }
    this.scheduleFlush();
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pendingFrames.length === 0 && this.pendingPtyChunks.length === 0) {
      return;
    }
    const linkFrames = this.pendingFrames;
    const ptyChunks = this.pendingPtyChunks;
    this.pendingFrames = [];
    this.pendingPtyChunks = [];
    this.onFlush({ linkFrames, ptyChunks });
  }

  reset(): void {
    this.disposed = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pendingFrames = [];
    this.pendingPtyChunks = [];
  }

  dispose(): void {
    this.reset();
    this.disposed = true;
  }

  private tryQueuePtyChunk(payload: Uint8Array): void {
    try {
      this.pendingPtyChunks.push(decodePtyChunkPayload(payload));
    } catch {
      return;
    }
  }

  private scheduleFlush(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.intervalMs);
  }
}
