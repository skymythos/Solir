import net from "node:net";
import {
  concatUint8Arrays,
  decodeBinaryFramesChunked,
  DEFAULT_BATCH_INTERVAL_MS,
  encodePtyChunkFrame,
  FrameBatcher,
  type FrameBatchFlushPayload,
} from "../shared/binaryFrame";

export interface UdsBridgeHandlers {
  readonly onBatch: (batch: FrameBatchFlushPayload) => void;
  readonly onDisconnect?: () => void;
  readonly onError?: (err: Error) => void;
  readonly batchIntervalMs?: number;
}

function toError(raw: unknown): Error {
  if (raw instanceof Error) {
    return raw;
  }
  return new Error(String(raw));
}

export class UdsBinaryBridge {
  private readonly handlers: UdsBridgeHandlers;
  private readonly batcher: FrameBatcher;
  private socket: net.Socket | null = null;
  private inboundBuffer: Uint8Array = new Uint8Array(0);
  private pendingOutbound: Uint8Array[] = [];
  private connected = false;

  constructor(handlers: UdsBridgeHandlers) {
    this.handlers = handlers;
    this.batcher = new FrameBatcher(
      (batch) => this.handlers.onBatch(batch),
      handlers.batchIntervalMs ?? DEFAULT_BATCH_INTERVAL_MS
    );
  }

  connect(socketPath: string, bootSecret: string): Promise<void> {
    this.close();
    this.batcher.reset();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const sock = net.createConnection(socketPath);
      this.socket = sock;

      sock.once("connect", () => {
        this.connected = true;
        sock.write(`${bootSecret}\n`);
        this.flushPendingOutbound(sock);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      sock.on("data", (chunk: Buffer) => {
        this.handleData(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      });

      sock.on("error", (err) => {
        if (!settled) {
          settled = true;
          reject(err);
          return;
        }
        this.handlers.onError?.(err);
      });

      sock.on("close", () => {
        this.connected = false;
        this.batcher.flush();
        this.handlers.onDisconnect?.();
      });
    });
  }

  sendFrame(rawFrame: Uint8Array): void {
    if (rawFrame.byteLength === 0) return;
    const sock = this.socket;
    if (sock === null || !this.connected || sock.destroyed) {
      this.pendingOutbound.push(rawFrame.slice());
      return;
    }
    sock.write(rawFrame);
  }

  sendPtyChunk(sessionId: string, data: Uint8Array): void {
    const frame = encodePtyChunkFrame(sessionId, data);
    this.sendFrame(frame);
  }

  close(): void {
    this.batcher.dispose();
    this.connected = false;
    this.inboundBuffer = new Uint8Array(0);
    this.pendingOutbound = [];
    const sock = this.socket;
    this.socket = null;
    if (sock !== null && !sock.destroyed) {
      sock.destroy();
    }
  }

  private handleData(chunk: Uint8Array): void {
    this.inboundBuffer = concatUint8Arrays(this.inboundBuffer, chunk);
    let decoded: ReturnType<typeof decodeBinaryFramesChunked>;
    try {
      decoded = decodeBinaryFramesChunked(this.inboundBuffer);
    } catch (err) {
      const error = toError(err);
      this.handlers.onError?.(error);
      this.close();
      return;
    }
    this.inboundBuffer = decoded.remainder;
    for (const frame of decoded.frames) {
      this.batcher.push(frame);
    }
  }

  private flushPendingOutbound(sock: net.Socket): void {
    if (this.pendingOutbound.length === 0) return;
    const queued = this.pendingOutbound;
    this.pendingOutbound = [];
    for (const frame of queued) {
      sock.write(frame);
    }
  }
}
