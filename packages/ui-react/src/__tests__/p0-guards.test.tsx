import { describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  MaasStateSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { NewProjectDialog } from "../components/dialogs/NewProjectDialog";
import { MaasGatewayForm } from "../components/settings/maas/MaasGatewayForm";
import { MaasGatewayPanel } from "../components/settings/maas/MaasGatewayPanel";
import { IsolationSettingsSection } from "../components/settings/general/SettingsGeneralSections";
import { SessionOverviewCard } from "../components/workspace/SessionOverviewCard";
import { StaveProvider } from "../primitives/StaveContext";

function makeUiTestGraph(supportsFilePicker: boolean) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const events: string[] = [];
  const copiedTexts: string[] = [];
  const secretValues = new Map<string, string>();
  const rpcBytes: Uint8Array[] = [];

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        rpcBytes.push(req.payload);
        if (req.op === ClefOp.MAAS_UPSERT_PROVIDER) {
          events.push("rpc:maas.upsertProvider");
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(MaasStateSchema, create(MaasStateSchema, {})),
            })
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
    hostUI: {
      setColorScheme() {},
      async copyToClipboard(text: string) {
        copiedTexts.push(text);
      },
      notify() {},
    },
    link,
    secureStorage: {
      async hasKey(k) {
        return secretValues.has(k);
      },
      async setSecret(k, v) {
        events.push(`secret:set:${k}`);
        secretValues.set(k, v);
      },
      async deleteSecret(k) {
        events.push(`secret:delete:${k}`);
        secretValues.delete(k);
      },
    },
    trust: {
      async publicKey() {
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "ab".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker,
    supportsP2PDirect: false,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  return { graph, events, copiedTexts, secretValues, rpcBytes };
}

describe("P0 UI Capability Gating, MaaS Secret Custody & Honest Sandbox Posture", () => {
  it("hides the directory picker button on mobile (supportsFilePicker=false) and renders it on desktop", async () => {
    const mobile = makeUiTestGraph(false);
    await mobile.graph.dispatcher.dispatch({ kind: "ui.setNewProjectDialog", open: true });
    const mobileView = render(
      <StaveProvider graph={mobile.graph}>
        <NewProjectDialog />
      </StaveProvider>
    );
    expect(mobileView.queryByText("Choose…")).toBeNull();
    mobileView.unmount();
    cleanup();
    mobile.graph.dispose();

    const desktop = makeUiTestGraph(true);
    await desktop.graph.dispatcher.dispatch({ kind: "ui.setNewProjectDialog", open: true });
    const desktopView = render(
      <StaveProvider graph={desktop.graph}>
        <NewProjectDialog />
      </StaveProvider>
    );
    expect(desktopView.queryByText("Choose…")).not.toBeNull();
    desktopView.unmount();
    cleanup();
    desktop.graph.dispose();
  });

  it("MaasGatewayForm stores API key in secureStorage before CLEF_OP_MAAS_UPSERT_PROVIDER with zero secret bytes on wire", async () => {
    const env = makeUiTestGraph(true);
    const view = render(
      <StaveProvider graph={env.graph}>
        <MaasGatewayForm editing={null} onCancelEdit={() => {}} />
      </StaveProvider>
    );

    const keyInput = view.getByPlaceholderText("sk-...");
    fireEvent.change(keyInput, { target: { value: "sk-ui-keychain-only-999" } });
    const submitBtn = view.getByRole("button", { name: /Save & Connect/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(env.events.includes("rpc:maas.upsertProvider")).toBe(true);
    });

    expect(env.events[0]).toMatch(/^secret:set:maas:/);
    expect(env.events[1]).toBe("rpc:maas.upsertProvider");
    const decodedRpc = env.rpcBytes.map((b) => new TextDecoder().decode(b)).join("");
    expect(decodedRpc).not.toContain("sk-ui-keychain-only-999");

    view.unmount();
    cleanup();
    env.graph.dispose();
  });

  it("renders read-only sandbox posture without a fake strictIsolation toggle and renders SessionOverviewCard with atomic slices", () => {
    const env = makeUiTestGraph(true);
    const isoView = render(
      <StaveProvider graph={env.graph}>
        <IsolationSettingsSection />
      </StaveProvider>
    );
    expect(isoView.container.textContent).toContain("Always Enforced");
    expect(isoView.container.textContent).toContain("Disabled (Zero Host Reads)");
    isoView.unmount();
    cleanup();

    const overviewView = render(
      <StaveProvider graph={env.graph}>
        <SessionOverviewCard />
      </StaveProvider>
    );
    expect(overviewView.container.textContent).toContain("Overview");
    overviewView.unmount();
    cleanup();
    env.graph.dispose();
  });

  it("MaasGatewayPanel renders full selectable sync error outside the row button and copies it via hostUI", async () => {
    const env = makeUiTestGraph(true);
    const fullError =
      'upstream /v1/models HTTP 401: {"error":{"code":"missing_platform_authorization","message":"Authorization header or x-api-key is required for ApiGo upstream"}}';
    const view = render(
      <StaveProvider graph={env.graph}>
        <MaasGatewayPanel
          providers={[
            {
              id: "prov-apigo",
              name: "ApiGo",
              baseUrl: "https://api.apigo.ai",
              rootUrl: "https://api.apigo.ai",
              apiKeyPreview: "sk-1****abcd",
              maskedApiKey: "sk-1****abcd",
              hasApiKey: true,
              connectorType: "apigo",
              gatewayKind: "apigo",
              enabled: true,
              models: [],
              cliAssignments: {},
              modelProtocols: {},
              lastSyncedAt: "",
              lastError: fullError,
              lastSyncError: fullError,
            },
          ]}
          selectedId="prov-apigo"
          onSelectId={() => {}}
        />
      </StaveProvider>
    );

    const errEl = view.getByTestId("maas-provider-sync-error");
    expect(errEl.textContent).toBe(fullError);
    expect(errEl.className).toContain("select-text");
    expect(errEl.className).not.toContain("truncate");
    expect(errEl.closest("button")).toBeNull();

    const copyBtn = view.getByTestId("maas-provider-copy-error");
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(env.copiedTexts).toEqual([fullError]);
    });

    view.unmount();
    cleanup();
    env.graph.dispose();
  });
});
