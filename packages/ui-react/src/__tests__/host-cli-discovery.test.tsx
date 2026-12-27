import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  InstallMethodKind,
  InstallToolRequestSchema,
  ListToolsResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxDriverKind,
  SandboxSettingsSchema,
  SetToolPathRequestSchema,
  ToolSource,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { HostCliDiscoveryCard } from "../components/settings/general/HostCliDiscoveryCard";

afterEach(cleanup);

function makeScannedToolsPayload(): Uint8Array {
  return toBinary(
    ListToolsResponseSchema,
    create(ListToolsResponseSchema, {
      discoveryEnabled: true,
      tools: [
        ...["qwen", "grok login", "dsh tui"].map((loginHint) => {
          const id = loginHint.split(" ")[0]!;
          return {
            id,
            name: id,
            installed: true,
            source: ToolSource.CUSTOM_PATH,
            binaryPath: "/Tools Space/$profile/" + id,
            capabilityTier: "tier1_acp",
            loginHint,
          };
        }),
        {
          id: "agy",
          name: "Antigravity",
          installed: false,
          source: ToolSource.DESKTOP_BRIDGE,
          binaryPath: "",
          customPath: "",
          version: "2.40.0",
          runtimeOrigin: "Antigravity Desktop (agentapi)",
          capabilityTier: "desktop_bridge",
          authenticated: true,
          loginHint: "agy login",
          installMethods: [
            {
              kind: InstallMethodKind.OFFICIAL_BINARY,
              label: "Solir Sandbox (Official Antigravity CLI)",
              command: "curl ...",
              available: true,
            },
          ],
          candidates: [
            {
              source: ToolSource.DESKTOP_BRIDGE,
              originLabel: "Antigravity Desktop (agentapi)",
              binaryPath: "/Users/me/.gemini/antigravity/bin/agentapi",
              version: "2.40.0",
              capabilityTier: "desktop_bridge",
              runnable: false,
            },
          ],
        },
        {
          id: "codex",
          name: "OpenAI Codex",
          installed: true,
          source: ToolSource.DESKTOP_APP,
          binaryPath: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
          customPath: "",
          version: "0.177.1",
          runtimeOrigin: "ChatGPT Desktop",
          capabilityTier: "tier1_native",
          authenticated: true,
          loginHint: "codex login",
          installMethods: [],
          candidates: [
            {
              source: ToolSource.HOST,
              originLabel: "Standalone CLI",
              binaryPath: "/opt/homebrew/bin/codex",
              version: "0.180.0",
              capabilityTier: "tier1_native",
              runnable: true,
            },
            {
              source: ToolSource.DESKTOP_APP,
              originLabel: "ChatGPT Desktop",
              binaryPath: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
              version: "0.177.1",
              capabilityTier: "tier1_native",
              runnable: true,
            },
          ],
        },
      ],
    })
  );
}

function makeSandboxSettingsPayload(): Uint8Array {
  return toBinary(
    SandboxSettingsSchema,
    create(SandboxSettingsSchema, {
      rootPath: "/solir/sandbox",
      driver: SandboxDriverKind.OS_NATIVE,
      activeProfileId: "default",
      profiles: [
        { id: "default", name: "Default", homePath: "/solir/sandbox/profiles/default/home" },
      ],
      discovery: { allowPathScan: true, allowAuthCheck: true, grantedAtUnix: 1n },
    })
  );
}

function createToolsHarness() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sent: RpcRequest[] = [];

  const respond = (reqId: string, payload: Uint8Array) => {
    const buf = toArrayBuffer(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
    for (const cb of listeners) cb(buf);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sent.push(req);
        if (req.op === ClefOp.SANDBOX_SET_DISCOVERY) {
          respond(req.reqId, makeSandboxSettingsPayload());
          continue;
        }
        if (
          req.op === ClefOp.TOOLS_SCAN ||
          req.op === ClefOp.TOOLS_INSTALL ||
          req.op === ClefOp.TOOLS_SET_PATH
        ) {
          respond(req.reqId, makeScannedToolsPayload());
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
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { graph: createObjectGraph({ native, capabilities }), sent };
}

describe("HostCliDiscoveryCard multi-source badges, switcher, and sandboxed agy CTA", () => {
  it("renders origin badges, runtime switcher, and desktop_bridge sandbox install action", async () => {
    const { graph, sent } = createToolsHarness();
    await graph.dispatcher.dispatch({
      kind: "sandbox.setDiscovery",
      allowPathScan: true,
      allowAuthCheck: true,
    });
    await graph.dispatcher.dispatch({ kind: "tools.scan", includeAuthCheck: true });

    const view = render(
      <StaveProvider graph={graph}>
        <HostCliDiscoveryCard />
      </StaveProvider>
    );

    for (const [id, variable, args] of [
      ["qwen", "QWEN_CODE_HOME", ""],
      ["grok", "GROK_HOME", " login"],
      ["dsh", "DSH_HOME", " tui"],
    ] as const) {
      const row = view.getByTestId("solir-tool-row-" + id);
      fireEvent.click(within(row).getByRole("button", { name: "Use another account" }));
      expect(row.textContent).toContain("-u " + variable);
      expect(row.textContent).toContain(
        'HOME="/solir/sandbox/profiles/default/home" "/Tools Space/\\$profile/' + id + '"' + args
      );
    }

    expect(view.getByTestId("solir-tool-origin-agy").textContent).toBe(
      "Antigravity Desktop (agentapi) · v2.40.0"
    );
    expect(view.getByTestId("solir-tool-origin-codex").textContent).toBe(
      "ChatGPT Desktop · v0.177.1"
    );
    expect(view.getByTestId("solir-tool-runtime-select-codex")).toBeTruthy();

    fireEvent.click(view.getByTestId("solir-tool-install-agy"));
    await waitFor(() => {
      const installReq = sent.find((r) => r.op === ClefOp.TOOLS_INSTALL);
      expect(installReq).toBeTruthy();
      const decoded = fromBinary(InstallToolRequestSchema, installReq!.payload);
      expect(decoded.toolId).toBe("agy");
      expect(decoded.method).toBe(InstallMethodKind.OFFICIAL_BINARY);
    });

    await graph.dispatcher.dispatch({
      kind: "tools.setPath",
      toolId: "codex",
      customPath: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    });
    const setReq = sent.find((r) => r.op === ClefOp.TOOLS_SET_PATH);
    expect(setReq).toBeTruthy();
    const decodedSet = fromBinary(SetToolPathRequestSchema, setReq!.payload);
    expect(decodedSet.toolId).toBe("codex");
    expect(decodedSet.customPath).toBe(
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
    );

    graph.dispose();
  });
});
