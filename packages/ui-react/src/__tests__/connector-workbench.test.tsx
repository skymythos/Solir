import { QuickPairConnectorDialog } from "../components/QuickPairConnectorDialog";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  ConnectorMaterialsExportZipResponseSchema,
  ConnectorMaterialsPushRequestSchema,
  ConnectorMaterialsPushResponseSchema,
  ConnectorMaterialsScanResponseSchema,
  ConnectorSetBrowserModeRequestSchema,
  ConnectorSnapshotSchema,
  FRAME_KIND,
  PbConnectorConnectionState,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxSettingsSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type ConnectorSnapshot,
  type MessageInitShape,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { ConnectorSettingsSection } from "../components/settings/ConnectorSettingsSection";
import { StaveProvider } from "../primitives/StaveContext";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

interface WorkbenchSeedOptions {
  readonly connector?: MessageInitShape<typeof ConnectorSnapshotSchema>;
  readonly allowPathScan?: boolean;
}

function makeWorkbenchGraph(seed: WorkbenchSeedOptions = {}) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const browserModeReqs: string[] = [];
  const pushSelectedIds: string[][] = [];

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
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          connector: seed.connector as MessageInitShape<typeof ConnectorSnapshotSchema> &
            Partial<ConnectorSnapshot>,
          sandbox: {
            discovery: { allowPathScan: seed.allowPathScan ?? false, allowAuthCheck: false },
          },
        })
      ),
    [ClefOp.SANDBOX_SET_DISCOVERY]: () =>
      toBinary(
        SandboxSettingsSchema,
        create(SandboxSettingsSchema, {
          discovery: { allowPathScan: true, allowAuthCheck: false },
        })
      ),
    [ClefOp.CONNECTOR_MATERIALS_SCAN]: () =>
      toBinary(
        ConnectorMaterialsScanResponseSchema,
        create(ConnectorMaterialsScanResponseSchema, {
          discoveryGranted: true,
          totalScrubbedKeys: 1,
          items: [
            {
              id: "mat-inst-1",
              kind: "instructions",
              source: "claude",
              scope: "global",
              name: "CLAUDE.md",
              preview: "Keep diffs small",
              sizeBytes: 32n,
              selectedByDefault: true,
            },
            {
              id: "mat-mcp-1",
              kind: "mcp",
              source: "codex",
              scope: "global",
              name: "linear",
              scrubbedKeys: ["LINEAR_API_KEY"],
              preview: "env keys: LINEAR_API_KEY",
              sizeBytes: 64n,
              selectedByDefault: true,
            },
            {
              id: "mat-sess-1",
              kind: "session",
              source: "claude",
              scope: "project",
              name: "Architecture thread",
              preview: "Earlier prompt",
              sizeBytes: 128n,
              selectedByDefault: false,
            },
          ],
        })
      ),
    [ClefOp.CONNECTOR_MATERIALS_PUSH]: (payload) => {
      const req = fromBinary(ConnectorMaterialsPushRequestSchema, payload);
      pushSelectedIds.push([...req.selectedIds]);
      return toBinary(
        ConnectorMaterialsPushResponseSchema,
        create(ConnectorMaterialsPushResponseSchema, {
          stagingId: "stg-ui-1",
          deviceName: "mac-studio",
          itemCount: req.selectedIds.length,
          createdAt: "2026-10-01T10:00:00Z",
          expiresAt: "2026-10-01T11:00:00Z",
          confirmUrl: "https://harness.example.com/my-ai/import?staged=latest",
        })
      );
    },
    [ClefOp.CONNECTOR_MATERIALS_EXPORT_ZIP]: () =>
      toBinary(
        ConnectorMaterialsExportZipResponseSchema,
        create(ConnectorMaterialsExportZipResponseSchema, {
          filePath: "/tmp/connector-export.zip",
          itemCount: 2,
          sizeBytes: 2048n,
        })
      ),
    [ClefOp.CONNECTOR_SET_BROWSER_MODE]: (payload) => {
      const req = fromBinary(ConnectorSetBrowserModeRequestSchema, payload);
      browserModeReqs.push(req.mode);
      return toBinary(
        ConnectorSnapshotSchema,
        create(ConnectorSnapshotSchema, {
          activeClusterId: req.clusterId || "cluster-1",
          profiles: [
            {
              clusterId: req.clusterId || "cluster-1",
              label: "Prod Cluster",
              endpointUrl: "https://harness.example.com",
              paired: true,
              state: PbConnectorConnectionState.ONLINE,
              deviceName: "mac-studio",
              workspaceId: "ws-prod",
              revision: 3n,
              capabilities: {
                browserMode: req.mode,
                desktopVscodeAvailable: true,
              },
            },
          ],
        })
      );
    },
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
  return { graph, sentOps, browserModeReqs, pushSelectedIds };
}

describe("Connector 4-card workbench settings UI", () => {
  it("renders paired online cluster, directories, capabilities, and updates browser mode", async () => {
    const env = makeWorkbenchGraph({
      connector: {
        activeClusterId: "cluster-1",
        profiles: [
          {
            clusterId: "cluster-1",
            label: "Prod Cluster",
            endpointUrl: "https://harness.example.com",
            paired: true,
            state: PbConnectorConnectionState.ONLINE,
            deviceName: "mac-studio",
            workspaceId: "ws-prod",
            userDisplayName: "Alice",
            revision: 3n,
            lastSeenUnixMs: 1700000000000n,
            directories: [{ id: "dir-1", path: "/repo/app", label: "app", branch: "main" }],
            capabilities: { browserMode: "isolated", desktopVscodeAvailable: true },
          },
        ],
      },
    });
    await env.graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const view = render(
      <StaveProvider graph={env.graph}>
        <ConnectorSettingsSection />
      </StaveProvider>
    );

    expect(view.getByText("Prod Cluster")).toBeTruthy();
    expect(view.getByText("rev 3")).toBeTruthy();
    expect(view.getByText("main")).toBeTruthy();
    expect(view.getByText("Available")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Attach" }));
    await waitFor(() => {
      expect(env.browserModeReqs).toEqual(["attach"]);
      expect(env.sentOps).toContain(ClefOp.CONNECTOR_SET_BROWSER_MODE);
    });

    env.graph.dispose();
  });

  it("shows workstation mutual-exclusion banner and disables push while keeping zip export usable", async () => {
    const env = makeWorkbenchGraph({
      allowPathScan: true,
      connector: {
        activeClusterId: "cluster-ws",
        profiles: [
          {
            clusterId: "cluster-ws",
            label: "Workstation",
            endpointUrl: "https://harness.example.com",
            paired: true,
            state: PbConnectorConnectionState.DISABLED_WORKSTATION,
            revision: 1n,
            lastSeenUnixMs: 1700000000000n,
            directories: [],
          },
        ],
      },
    });
    await env.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await env.graph.dispatcher.dispatch({ kind: "connector.scanMaterials" });

    const view = render(
      <StaveProvider graph={env.graph}>
        <ConnectorSettingsSection />
      </StaveProvider>
    );

    expect(view.getByText("Paused on Workstation Tier")).toBeTruthy();
    const pushBtn = view.getByRole("button", { name: "Push to Harness Staging" });
    const zipBtn = view.getByRole("button", { name: "Export Scrubbed .zip" });
    expect((pushBtn as HTMLButtonElement).disabled).toBe(true);
    expect((zipBtn as HTMLButtonElement).disabled).toBe(false);
    env.graph.dispose();
  });

  it("prompts inline for discovery grant, defaults sessions unchecked, pushes staging, and exports zip", async () => {
    const env = makeWorkbenchGraph({
      allowPathScan: false,
      connector: {
        activeClusterId: "cluster-1",
        profiles: [
          {
            clusterId: "cluster-1",
            label: "Prod Cluster",
            endpointUrl: "https://harness.example.com",
            paired: true,
            state: PbConnectorConnectionState.ONLINE,
            revision: 1n,
            lastSeenUnixMs: 1700000000000n,
            directories: [],
          },
        ],
      },
    });
    await env.graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const view = render(
      <StaveProvider graph={env.graph}>
        <ConnectorSettingsSection />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "Allow Discovery & Scan" }));

    await waitFor(() => {
      expect(env.sentOps).toContain(ClefOp.SANDBOX_SET_DISCOVERY);
      expect(env.sentOps).toContain(ClefOp.CONNECTOR_MATERIALS_SCAN);
      expect(view.getByText("CLAUDE.md")).toBeTruthy();
    });

    const instCheckbox = view.getByRole("checkbox", { name: "CLAUDE.md" }) as HTMLInputElement;
    const mcpCheckbox = view.getByRole("checkbox", { name: "linear" }) as HTMLInputElement;
    const sessCheckbox = view.getByRole("checkbox", {
      name: "Architecture thread",
    }) as HTMLInputElement;
    expect(instCheckbox.checked).toBe(true);
    expect(mcpCheckbox.checked).toBe(true);
    expect(sessCheckbox.checked).toBe(false);
    expect(view.getByText(/Key names only: LINEAR_API_KEY/)).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Push to Harness Staging" }));
    await waitFor(() => {
      expect(env.pushSelectedIds[0]).toEqual(["mat-inst-1", "mat-mcp-1"]);
      expect(view.getByText(/stg-ui-1/)).toBeTruthy();
      expect(view.getByRole("button", { name: "Confirm in Harness Console" })).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: "Export Scrubbed .zip" }));
    await waitFor(() => {
      expect(view.getByText(/\/tmp\/connector-export\.zip/)).toBeTruthy();
    });

    env.graph.dispose();
  });

  it("prefills quick pair without connecting or reusing codes between servers", async () => {
    const env = makeWorkbenchGraph();
    await env.graph.dispatcher.dispatch({ kind: "connector.setQuickPairModal", open: true });
    const view = render(
      <StaveProvider graph={env.graph}>
        <QuickPairConnectorDialog />
      </StaveProvider>
    );
    const url = view.getByLabelText("Cluster URL") as HTMLInputElement;
    const code = view.getByLabelText("Pairing Code") as HTMLInputElement;
    const pair = view.getByRole("button", { name: "Pair & Connect" }) as HTMLButtonElement;
    fireEvent.change(code, {
      target: {
        value:
          "skymythos-connector://pair?endpoint=https%3A%2F%2Fcluster.example.org&code=one-time&label=Work",
      },
    });
    expect(code.type).toBe("password");
    expect(code.value).toBe("one-time");
    expect(url.value).toBe("https://cluster.example.org");
    expect(pair.disabled).toBe(false);
    fireEvent.change(url, { target: { value: "https://second.example.org" } });
    expect(code.value).toBe("");
    expect(pair.disabled).toBe(true);
    fireEvent.change(code, { target: { value: "old-code" } });
    fireEvent.change(url, {
      target: { value: "skymythos-connector://pair?endpoint=https%3A%2F%2Fthird.example.org" },
    });
    expect(code.value).toBe("");
    expect(pair.disabled).toBe(true);
    expect(env.sentOps).not.toContain(ClefOp.CONNECTOR_PAIR_EXCHANGE);
    env.graph.dispose();
  });

  it("auto-fills endpoint, label, and pairing code when pasting a deep link", () => {
    const env = makeWorkbenchGraph();
    const view = render(
      <StaveProvider graph={env.graph}>
        <ConnectorSettingsSection />
      </StaveProvider>
    );

    const endpointInput = view.getByLabelText("Cluster URL") as HTMLInputElement;
    const labelInput = view.getByLabelText("Display Name") as HTMLInputElement;
    const codeInput = view.getByLabelText("Pairing Code") as HTMLInputElement;

    fireEvent.change(endpointInput, {
      target: {
        value:
          "skymythos-connector://pair?endpoint=https%3A%2F%2Fharness.example.com&code=lc-5555&label=Prod",
      },
    });

    expect(endpointInput.value).toBe("https://harness.example.com");
    expect(labelInput.value).toBe("Prod");
    expect(codeInput.value).toBe("lc-5555");
    expect(codeInput.type).toBe("password");
    fireEvent.change(endpointInput, {
      target: {
        value:
          "skymythos-connector://pair?endpoint=https%3A%2F%2Fuser%3Apw%40cloud.example.org&code=private",
      },
    });
    expect(endpointInput.value).toBe("");
    expect(codeInput.value).toBe("");
    expect(env.sentOps).not.toContain(ClefOp.CONNECTOR_PAIR_EXCHANGE);
    env.graph.dispose();
  });
});
