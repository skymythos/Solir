import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  UpdaterStatusResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { SettingsPage } from "../components/settings/SettingsPage";
import { PluginBrandIcon } from "../components/workspace/PluginBrandIcon";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

function makeUpdaterGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];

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

  const rpcHandlers: Readonly<Record<number, (payload: Uint8Array) => Uint8Array>> = {
    [ClefOp.UPDATER_CHECK]: () =>
      toBinary(
        UpdaterStatusResponseSchema,
        create(UpdaterStatusResponseSchema, {
          currentVersion: "1.0.0",
          latestVersion: "1.2.0",
          updateAvailable: true,
          verifiedDualPqc: true,
          stagedVersion: "1.2.0",
          status: "staged",
          detail: "Verified TUF metadata with Ed25519 + ML-DSA-87",
          checkedAt: "2026-12-14T10:12:00Z",
        })
      ),
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        const handler = rpcHandlers[req.op];
        if (handler) {
          respond(req.reqId, handler(req.payload));
          continue;
        }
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
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  return { graph, sentOps };
}

describe("Stage C PQC Updater settings placement and DingTalk plugin brand", () => {
  it("renders PQC Updater inside Safety & Isolation and runs updater.check", async () => {
    const env = makeUpdaterGraph();
    const view = render(
      <StaveProvider graph={env.graph}>
        <SettingsPage />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "Safety & Isolation" }));
    await waitFor(() => {
      expect(view.getByTestId("solir-pqc-updater-card")).toBeTruthy();
    });

    const updaterCard = view.getByTestId("solir-pqc-updater-card");
    expect(within(updaterCard).getByTestId("solir-updater-pqc-badge").textContent).toContain(
      "Ed25519 + FIPS 204 ML-DSA-87"
    );
    expect(within(updaterCard).getByTestId("solir-updater-verified-badge").textContent).toBe(
      "Awaiting Verification"
    );

    fireEvent.click(within(updaterCard).getByTestId("solir-updater-check-btn"));

    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.UPDATER_CHECK);
      expect(within(updaterCard).getByTestId("solir-updater-current-version").textContent).toBe(
        "1.0.0"
      );
      expect(within(updaterCard).getByTestId("solir-updater-latest-version").textContent).toBe(
        "1.2.0"
      );
      expect(within(updaterCard).getByTestId("solir-updater-staged-version").textContent).toBe(
        "1.2.0"
      );
      expect(within(updaterCard).getByTestId("solir-updater-verified-badge").textContent).toBe(
        "Dual-Signature Verified"
      );
      expect(within(updaterCard).getByTestId("solir-updater-status-badge").textContent).toBe(
        "Staged for restart"
      );
    });

    env.graph.dispose();
  });

  it("renders brand logo for solir.dingtalk", () => {
    const view = render(<PluginBrandIcon pluginId="solir.dingtalk" />);
    const el = view.container.querySelector('[data-plugin-icon="dingtalk"]');
    expect(el).toBeTruthy();
  });
});
