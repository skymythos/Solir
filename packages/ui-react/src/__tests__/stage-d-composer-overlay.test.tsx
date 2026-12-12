import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ApprovalRecordSchema,
  FRAME_KIND,
  PbApprovalStatus,
  RiskLevel,
  RpcRequestSchema,
  RpcResponseSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  TurnEventSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { ComposerDock } from "../components/ComposerDock";
import { MiniOverlayApp } from "../components/MiniOverlayApp";
import { StaveProvider } from "../primitives/StaveContext";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

interface MockGlobalSolirElectron {
  solirElectron?: {
    desktopDelight?: {
      captureAppshot?: (mode: string) => Promise<{
        ok: boolean;
        mode: "both" | "screenshot" | "ax_tree";
        windowTitle: string;
        appName?: string;
        screenshotDataUrl: string | null;
        axTreeSummary: string | null;
      }>;
      submitOverlayPrompt?: (prompt: string) => Promise<void>;
    };
  };
}

afterEach(() => {
  cleanup();
  delete (globalThis as MockGlobalSolirElectron).solirElectron;
});

function makeStageDGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  let seq = 0n;

  const emit = (ab: ArrayBuffer) => {
    for (const cb of listeners) cb(ab);
  };

  const respond = (reqId: string, payload: Uint8Array) => {
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
      )
    );
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        respond(req.reqId, new Uint8Array());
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
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  const pushDelta = (op: SyncDeltaOp, sessionId: string, payload: Uint8Array) => {
    seq += 1n;
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.SESSIONS,
          epoch: 1n,
          seq,
          op,
          sessionId,
          payload,
          timestampUnixMs: BigInt(Date.now()),
        })
      )
    );
  };

  return { graph, pushDelta };
}

describe("Stage D composer popovers and Alt+Space mini overlay", () => {
  it("toggles Appshot modes, captures locally, and attaches to composer draft", async () => {
    const { graph } = makeStageDGraph();
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );

    fireEvent.click(view.getByLabelText("Appshot"));
    expect(
      view.getByText(
        "Capture a window screenshot and macOS Accessibility Tree locally (zero cloud)."
      )
    ).toBeTruthy();

    fireEvent.click(view.getByText("Screenshot Only"));
    expect(graph.getState().appshotMode).toBe("screenshot");

    fireEvent.click(view.getByText("AX Plaintext Only"));
    expect(graph.getState().appshotMode).toBe("ax_tree");

    fireEvent.click(view.getByText("Screenshot + AX Tree"));
    expect(graph.getState().appshotMode).toBe("both");

    fireEvent.click(view.getByText("Capture Window"));
    await waitFor(() => {
      expect(graph.getState().latestAppshot).not.toBeNull();
    });
    expect(view.getByText("AXWindow: Solir")).toBeTruthy();

    fireEvent.click(view.getByText("Attach to Prompt"));
    await waitFor(() => {
      expect(graph.getState().composerDraftSeed).toContain("[Appshot: Solir");
      expect(graph.getState().composerDraftSeed).toContain("AXWindow: Solir");
    });

    const composerInput = view.getByRole("textbox") as HTMLTextAreaElement;
    expect(composerInput.value).toContain("AXWindow: Solir");
  });

  it("uses Electron desktopDelight.captureAppshot bridge when available", async () => {
    const captureAppshot = vi.fn().mockResolvedValue({
      ok: true,
      mode: "both" as const,
      windowTitle: "Solir Design Spec",
      appName: "Figma",
      screenshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      axTreeSummary: "AXWindow: Solir Design Spec",
    });
    (globalThis as MockGlobalSolirElectron).solirElectron = {
      desktopDelight: { captureAppshot },
    };

    const { graph } = makeStageDGraph();
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );

    fireEvent.click(view.getByLabelText("Appshot"));
    fireEvent.click(view.getByText("Capture Window"));

    await waitFor(() => {
      expect(captureAppshot).toHaveBeenCalledWith("both");
      expect(view.getByText("Solir Design Spec")).toBeTruthy();
      expect(view.getByText("AXWindow: Solir Design Spec")).toBeTruthy();
    });

    const img = view.getByAltText("Solir Design Spec") as HTMLImageElement;
    expect(img.src).toContain("data:image/png;base64,");
  });

  it("renders On-Device Dictation badge, edits engineering dictionary, and applies corrected transcript", async () => {
    const { graph } = makeStageDGraph();
    const view = render(
      <StaveProvider graph={graph}>
        <ComposerDock />
      </StaveProvider>
    );

    fireEvent.click(view.getByLabelText("Local Dictation"));
    expect(view.getByText("On-Device Only (INV-13)")).toBeTruthy();
    expect(graph.getState().dictationActive).toBe(true);

    const spokenInput = view.getByPlaceholderText("Spoken phrase");
    const replacementInput = view.getByPlaceholderText("Exact term");
    const addButton = view.getByText("Add Term");

    fireEvent.change(spokenInput, { target: { value: "so leer" } });
    fireEvent.change(replacementInput, { target: { value: "Solir" } });
    fireEvent.click(addButton);

    fireEvent.change(spokenInput, { target: { value: "proto buf" } });
    fireEvent.change(replacementInput, { target: { value: "Protobuf" } });
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(
        graph
          .getState()
          .dictationDictionary.some((e) => e.spoken === "so leer" && e.replacement === "Solir")
      ).toBe(true);
      expect(
        graph
          .getState()
          .dictationDictionary.some((e) => e.spoken === "proto buf" && e.replacement === "Protobuf")
      ).toBe(true);
    });

    const transcriptInput = view.getByPlaceholderText(
      "Speak or paste local dictation transcript..."
    );
    fireEvent.change(transcriptInput, { target: { value: "open so leer proto buf" } });
    fireEvent.click(view.getByText("Apply to Prompt"));

    await waitFor(() => {
      expect(graph.getState().composerDraftSeed).toBe("open Solir Protobuf");
    });

    const composerInput = document.getElementById("solir-composer-input") as HTMLTextAreaElement;
    expect(composerInput.value).toBe("open Solir Protobuf");
  });

  it("renders MiniOverlayApp active runs and pending approvals and dispatches quick prompt", async () => {
    const { graph, pushDelta } = makeStageDGraph();
    pushDelta(
      SyncDeltaOp.TURN_STARTED,
      "sess-run-1",
      toBinary(TurnEventSchema, create(TurnEventSchema, { sessionId: "sess-run-1", runId: "r-1" }))
    );
    pushDelta(
      SyncDeltaOp.TURN_STARTED,
      "sess-run-2",
      toBinary(TurnEventSchema, create(TurnEventSchema, { sessionId: "sess-run-2", runId: "r-2" }))
    );
    pushDelta(
      SyncDeltaOp.APPROVAL_UPDATED,
      "sess-run-1",
      toBinary(
        ApprovalRecordSchema,
        create(ApprovalRecordSchema, {
          approvalId: "ap-pending-1",
          runId: "r-1",
          sessionId: "sess-run-1",
          riskLevel: RiskLevel.HIGH,
          title: "Approve git push",
          action: "git push origin main",
          impactScope: "remote",
          channel: "local",
          status: PbApprovalStatus.PENDING,
          createdAt: "2026-12-13T00:00:00Z",
        })
      )
    );
    pushDelta(
      SyncDeltaOp.APPROVAL_UPDATED,
      "sess-run-2",
      toBinary(
        ApprovalRecordSchema,
        create(ApprovalRecordSchema, {
          approvalId: "ap-approved-1",
          runId: "r-2",
          sessionId: "sess-run-2",
          riskLevel: RiskLevel.HIGH,
          title: "Already approved",
          action: "ls",
          impactScope: "workspace",
          channel: "local",
          status: PbApprovalStatus.APPROVED,
          createdAt: "2026-12-13T00:00:00Z",
        })
      )
    );

    const view = render(
      <StaveProvider graph={graph}>
        <MiniOverlayApp />
      </StaveProvider>
    );

    const activeBadge = view.getByTestId("solir-overlay-active-runs");
    expect(within(activeBadge).getByText("Active")).toBeTruthy();
    expect(within(activeBadge).getByText("2")).toBeTruthy();

    const approvalsBadge = view.getByTestId("solir-overlay-pending-approvals");
    expect(within(approvalsBadge).getByText("Approvals")).toBeTruthy();
    expect(within(approvalsBadge).getByText("1")).toBeTruthy();

    const input = view.getByPlaceholderText("Quick dispatch to Solir (Enter to send)...");
    fireEvent.change(input, { target: { value: "Review Stage D overlay wiring" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(graph.getState().composerDraftSeed).toBe("Review Stage D overlay wiring");
      expect(graph.getState().activeTab).toBe("chat");
    });

    const submitOverlayPrompt = vi.fn().mockResolvedValue(undefined);
    (globalThis as MockGlobalSolirElectron).solirElectron = {
      desktopDelight: { submitOverlayPrompt },
    };

    fireEvent.change(input, { target: { value: "Send via Electron bridge" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(submitOverlayPrompt).toHaveBeenCalledWith("Send via Electron bridge");
    });
  });
});
