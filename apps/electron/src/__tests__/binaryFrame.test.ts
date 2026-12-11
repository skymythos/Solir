import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeBinaryFramesChunked,
  decodePtyChunkPayload,
  encodeBinaryFrame,
  encodePtyChunkFrame,
  encodePtyChunkPayload,
  FRAME_KIND,
  FrameBatcher,
  type FrameBatchFlushPayload,
} from "../shared/binaryFrame";
import { UdsBinaryBridge } from "../main/udsBridge";

describe("binaryFrame codec and 16ms FrameBatcher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("encodes and decodes chunked 5-byte binary frames across arbitrary splits", () => {
    const p1 = new TextEncoder().encode("hello-clef");
    const p2 = encodePtyChunkPayload("pty-1", new TextEncoder().encode("ls -la\n"));
    const f1 = encodeBinaryFrame(FRAME_KIND.RPC_RES, p1);
    const f2 = encodeBinaryFrame(FRAME_KIND.PTY_CHUNK, p2);

    const combined = new Uint8Array(f1.byteLength + f2.byteLength);
    combined.set(f1, 0);
    combined.set(f2, f1.byteLength);

    const splitAt = f1.byteLength + 3;
    const firstPass = decodeBinaryFramesChunked(combined.subarray(0, splitAt));
    expect(firstPass.frames).toHaveLength(1);
    expect(firstPass.frames[0]?.kind).toBe(FRAME_KIND.RPC_RES);
    expect(new TextDecoder().decode(firstPass.frames[0]?.payload)).toBe("hello-clef");
    expect(firstPass.remainder.byteLength).toBe(3);

    const rest = new Uint8Array(firstPass.remainder.byteLength + (combined.byteLength - splitAt));
    rest.set(firstPass.remainder, 0);
    rest.set(combined.subarray(splitAt), firstPass.remainder.byteLength);

    const secondPass = decodeBinaryFramesChunked(rest);
    expect(secondPass.frames).toHaveLength(1);
    expect(secondPass.remainder.byteLength).toBe(0);
    const pty = decodePtyChunkPayload(secondPass.frames[0]!.payload);
    expect(pty.sessionId).toBe("pty-1");
    expect(new TextDecoder().decode(pty.data)).toBe("ls -la\n");
  });

  it("coalesces inbound control and 0x31 PTY chunks on a 16ms tick", () => {
    vi.useFakeTimers();
    const flushes: FrameBatchFlushPayload[] = [];
    const batcher = new FrameBatcher((batch) => flushes.push(batch), 16);

    const rpcRaw = encodeBinaryFrame(FRAME_KIND.SYNC_DELTA, new Uint8Array([1, 2, 3]));
    const ptyRaw1 = encodePtyChunkFrame("term-a", new TextEncoder().encode("chunk-1"));
    const ptyRaw2 = encodePtyChunkFrame("term-a", new TextEncoder().encode("chunk-2"));

    const decoded = decodeBinaryFramesChunked(new Uint8Array([...rpcRaw, ...ptyRaw1, ...ptyRaw2]));
    for (const frame of decoded.frames) {
      batcher.push(frame);
    }

    expect(flushes).toHaveLength(0);
    vi.advanceTimersByTime(15);
    expect(flushes).toHaveLength(0);
    vi.advanceTimersByTime(1);

    expect(flushes).toHaveLength(1);
    expect(flushes[0]?.linkFrames).toHaveLength(3);
    expect(flushes[0]?.ptyChunks).toHaveLength(2);
    expect(flushes[0]?.ptyChunks[0]?.sessionId).toBe("term-a");
    expect(new TextDecoder().decode(flushes[0]?.ptyChunks[1]?.data)).toBe("chunk-2");
    batcher.dispose();
  });

  it("handshakes bootSecret and relays 5-byte frames over a local Unix socket", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-uds-test-"));
    const sockPath = path.join(tmpDir, "test.sock");
    let receivedBootSecret = "";
    const serverReceived: Uint8Array[] = [];

    const server = net.createServer((socket) => {
      let handshakeDone = false;
      let buf: Uint8Array = new Uint8Array(0);
      socket.on("data", (chunk: Buffer) => {
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        if (!handshakeDone) {
          const text = new TextDecoder().decode(bytes);
          const nlIdx = text.indexOf("\n");
          if (nlIdx >= 0) {
            receivedBootSecret = text.slice(0, nlIdx);
            handshakeDone = true;
            const remaining = bytes.subarray(nlIdx + 1);
            buf = new Uint8Array(remaining);
          }
        } else {
          const merged = new Uint8Array(buf.byteLength + bytes.byteLength);
          merged.set(buf, 0);
          merged.set(bytes, buf.byteLength);
          buf = merged;
        }
        if (handshakeDone && buf.byteLength > 0) {
          const parsed = decodeBinaryFramesChunked(buf);
          buf = parsed.remainder;
          for (const frame of parsed.frames) {
            serverReceived.push(frame.rawFrame);
            socket.write(frame.rawFrame);
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    const batches: FrameBatchFlushPayload[] = [];
    const bridge = new UdsBinaryBridge({
      batchIntervalMs: 16,
      onBatch(batch) {
        batches.push(batch);
      },
    });

    try {
      await bridge.connect(sockPath, "secret-token-xyz");
      bridge.sendPtyChunk("sess-9", new TextEncoder().encode("echo ok\n"));

      await new Promise<void>((resolve) => setTimeout(resolve, 80));
      expect(receivedBootSecret).toBe("secret-token-xyz");
      expect(serverReceived).toHaveLength(1);
      expect(batches.length).toBeGreaterThanOrEqual(1);
      const firstBatch = batches[0]!;
      expect(firstBatch.ptyChunks).toHaveLength(1);
      expect(firstBatch.ptyChunks[0]?.sessionId).toBe("sess-9");
      expect(new TextDecoder().decode(firstBatch.ptyChunks[0]?.data)).toBe("echo ok\n");
    } finally {
      bridge.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
