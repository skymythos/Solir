import { describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  UploadAttachmentResponseSchema,
  UploadAttachmentRequestSchema,
  SessionSchema,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  fromBinary,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerDock } from "../components/ComposerDock";
import { extractClipboardFiles, resolvePastedFilename } from "../components/composerPaste";

function emitUploadResponse(
  listeners: ReadonlySet<(buf: ArrayBuffer) => void>,
  reqId: string,
  payload: Uint8Array
): void {
  const ab = toArrayBuffer(
    encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
      reqId,
      ok: true,
      payload,
    })
  );
  for (const cb of listeners) cb(ab);
}

function makeUploadGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const uploadedOps: number[] = [];
  const prompts: { sessionId: string; attachments: string[] }[] = [];

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        uploadedOps.push(req.op);
        if (req.op === ClefOp.SESSION_CREATE) {
          emitUploadResponse(
            listeners,
            req.reqId,
            toBinary(
              SessionSchema,
              create(SessionSchema, { id: "uploads", toolId: "claude", title: "Uploads" })
            )
          );
        }
        if (req.op === ClefOp.SESSION_SEND) {
          const { sessionId, attachments } = fromBinary(SendPromptRequestSchema, req.payload);
          prompts.push({ sessionId, attachments });
          emitUploadResponse(
            listeners,
            req.reqId,
            toBinary(
              SendPromptResponseSchema,
              create(SendPromptResponseSchema, { runId: "upload-test", userEventSeq: 2n })
            )
          );
        }
        if (req.op === ClefOp.SESSION_UPLOAD_ATTACHMENT) {
          const upload = fromBinary(UploadAttachmentRequestSchema, req.payload);
          expect(upload.sessionId).toBe("uploads");
          emitUploadResponse(
            listeners,
            req.reqId,
            toBinary(
              UploadAttachmentResponseSchema,
              create(UploadAttachmentResponseSchema, {
                path: `/tmp/solir/uploads/${upload.filename}`,
              })
            )
          );
        }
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
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "sig-ok",
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { graph: createObjectGraph({ native, capabilities }), uploadedOps, prompts };
}

describe("Composer clipboard image paste", () => {
  it("resolves pasted clipboard filenames cleanly", () => {
    const genericPng = new File(["abc"], "image.png", { type: "image/png" });
    expect(resolvePastedFilename(genericPng, 0, 1700000)).toBe("pasted-image-1700000-1.png");

    const unnamedJpg = new File(["abc"], "", { type: "image/jpeg" });
    expect(resolvePastedFilename(unnamedJpg, 1, 1700000)).toBe("pasted-image-1700000-2.jpg");

    const namedFile = new File(["abc"], "architecture-diagram.png", { type: "image/png" });
    expect(resolvePastedFilename(namedFile, 0, 1700000)).toBe("architecture-diagram.png");
  });

  it("defers session creation until send after a multi-file paste and sends both attachments in ComposerDock", async () => {
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], "image.png", {
      type: "image/png",
    });
    const textFile = new File(["review"], "notes.txt", { type: "text/plain" });
    const clipboardData = {
      items: [pngFile, textFile].map((file) => ({ kind: "file", getAsFile: () => file })),
      files: [pngFile, textFile],
    } as unknown as DataTransfer;

    expect(extractClipboardFiles(clipboardData)).toEqual([pngFile, textFile]);
    expect(extractClipboardFiles(null)).toEqual([]);

    const { graph, uploadedOps, prompts } = makeUploadGraph();
    const { container } = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );
    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();

    if (!textarea) throw new Error("Initial composer missing");
    const imagePasteNotPrevented = fireEvent.paste(textarea, { clipboardData });
    expect(imagePasteNotPrevented).toBe(false);

    await waitFor(() => {
      expect(uploadedOps).toEqual([]);
      expect(graph.getState().activeSessionId).toBe("");
      expect(graph.getState().composerAttachments).toHaveLength(2);
    });

    const activeInput = container.querySelector("textarea");
    if (!activeInput) throw new Error("Composer missing after session creation");
    const textOnly = { items: [], files: [] } as unknown as DataTransfer;
    const textPasteNotPrevented = fireEvent.paste(activeInput, { clipboardData: textOnly });
    expect(textPasteNotPrevented).toBe(true);

    const attachments = [
      expect.stringMatching(/^\/tmp\/solir\/uploads\/pasted-image-\d+-1\.png$/),
      "/tmp/solir/uploads/notes.txt",
    ];
    fireEvent.change(activeInput, { target: { value: "Review these files" } });
    fireEvent.keyDown(activeInput, { key: "Enter" });
    await waitFor(() => {
      expect(prompts).toEqual([{ sessionId: "uploads", attachments }]);
      expect(graph.getState().composerAttachments).toEqual([]);
    });
    expect(uploadedOps.filter((op) => op === ClefOp.SESSION_CREATE)).toHaveLength(1);
    cleanup();
    graph.dispose();
  });
});
