import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  ConfigImportApplyRequestSchema,
  ConfigImportApplyResponseSchema,
  ConfigImportPreviewRequestSchema,
  ConfigImportPreviewResponseSchema,
  FRAME_KIND,
  PluginEntrySchema,
  PluginInstallRequestSchema,
  PluginRemoveRequestSchema,
  PluginRemoveResponseSchema,
  PluginToggleRequestSchema,
  PluginUpdateRequestSchema,
  PluginsListResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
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
import { MarketPluginCard } from "../components/workspace/MarketPluginCard";
import { MarketSubView } from "../components/workspace/MarketSubView";

afterEach(cleanup);

interface StageCMockOptions {
  readonly discoveryGranted?: boolean;
}

type RpcHandler = (req: RpcRequest) => Uint8Array;

const SAMPLE_PANEL = {
  id: "panel-metrics",
  title: "Live Build Metrics",
  slot: "workbench_tab",
  summary: "Displays deterministic build latency and cache hit ratios",
  a2uiSurfaceJson: '{"type":"surface"}',
  actions: ["refresh", "export_csv"],
};

function makePluginsListPayload(): Uint8Array {
  return toBinary(
    PluginsListResponseSchema,
    create(PluginsListResponseSchema, {
      plugins: [
        {
          id: "plug-metrics",
          name: "Solir Metrics",
          version: "1.0.0",
          description: "Signed telemetry dashboard plugin",
          author: "Solir Labs",
          installed: false,
          enabled: false,
          signatureVerified: true,
          signatureScheme: "Ed25519+ML-DSA-87",
          permissionFingerprint: "abcdef0123456789fedcba9876543210",
          capabilities: ["read_workspace"],
          pendingUpdateVersion: "",
          pendingCapabilities: [],
          updateGrowsAccess: false,
          panels: [SAMPLE_PANEL],
        },
      ],
    })
  );
}

function makePluginInstallPayload(req: RpcRequest): Uint8Array {
  const input = fromBinary(PluginInstallRequestSchema, req.payload);
  return toBinary(
    PluginEntrySchema,
    create(PluginEntrySchema, {
      id: input.pluginId,
      name: "Solir Metrics",
      version: "1.0.0",
      description: "Signed telemetry dashboard plugin",
      author: "Solir Labs",
      installed: true,
      enabled: true,
      signatureVerified: true,
      signatureScheme: "Ed25519+ML-DSA-87",
      permissionFingerprint: input.consentFingerprint,
      capabilities: ["read_workspace"],
      pendingUpdateVersion: "1.1.0",
      pendingCapabilities: ["read_workspace", "network_egress"],
      updateGrowsAccess: true,
      panels: [SAMPLE_PANEL],
    })
  );
}

function makePluginUpdatePayload(req: RpcRequest): Uint8Array {
  const input = fromBinary(PluginUpdateRequestSchema, req.payload);
  return toBinary(
    PluginEntrySchema,
    create(PluginEntrySchema, {
      id: input.pluginId,
      name: "Solir Metrics",
      version: "1.1.0",
      description: "Signed telemetry dashboard plugin",
      author: "Solir Labs",
      installed: true,
      enabled: true,
      signatureVerified: true,
      signatureScheme: "Ed25519+ML-DSA-87",
      permissionFingerprint: input.consentFingerprint,
      capabilities: ["read_workspace", "network_egress"],
      pendingUpdateVersion: "",
      pendingCapabilities: [],
      updateGrowsAccess: false,
      panels: [SAMPLE_PANEL],
    })
  );
}

function makePluginTogglePayload(req: RpcRequest): Uint8Array {
  const input = fromBinary(PluginToggleRequestSchema, req.payload);
  return toBinary(
    PluginEntrySchema,
    create(PluginEntrySchema, {
      id: input.pluginId,
      name: "Solir Metrics",
      version: "1.1.0",
      description: "Signed telemetry dashboard plugin",
      author: "Solir Labs",
      installed: true,
      enabled: input.enabled,
      signatureVerified: true,
      signatureScheme: "Ed25519+ML-DSA-87",
      permissionFingerprint: "abcdef0123456789fedcba9876543210",
      capabilities: ["read_workspace", "network_egress"],
      updateGrowsAccess: false,
      panels: [SAMPLE_PANEL],
    })
  );
}

function makePluginRemovePayload(req: RpcRequest): Uint8Array {
  const input = fromBinary(PluginRemoveRequestSchema, req.payload);
  return toBinary(
    PluginRemoveResponseSchema,
    create(PluginRemoveResponseSchema, {
      pluginId: input.pluginId,
      removed: true,
    })
  );
}

function makeConfigPreviewPayload(discoveryGranted: boolean): Uint8Array {
  if (!discoveryGranted) {
    return toBinary(
      ConfigImportPreviewResponseSchema,
      create(ConfigImportPreviewResponseSchema, {
        discoveryGranted: false,
        candidates: [],
      })
    );
  }
  return toBinary(
    ConfigImportPreviewResponseSchema,
    create(ConfigImportPreviewResponseSchema, {
      discoveryGranted: true,
      candidates: [
        {
          id: "cand-agents",
          source: "claude",
          category: "agents_md",
          name: "CLAUDE.md",
          sourcePath: "/Users/dev/.claude/CLAUDE.md",
          preview: "# Solir engineering rules",
          contentSha256: "1111aaaa",
          alreadyImported: false,
          requiresTrustApproval: false,
        },
        {
          id: "cand-hook",
          source: "codex",
          category: "hook",
          name: "pre-commit-guard",
          sourcePath: "/Users/dev/.codex/hooks/pre-commit.sh",
          preview: "scripts/check-gate.sh",
          contentSha256: "2222bbbb",
          alreadyImported: false,
          requiresTrustApproval: true,
        },
      ],
    })
  );
}

function makeConfigApplyPayload(req: RpcRequest): Uint8Array {
  const input = fromBinary(ConfigImportApplyRequestSchema, req.payload);
  return toBinary(
    ConfigImportApplyResponseSchema,
    create(ConfigImportApplyResponseSchema, {
      importedCount: input.candidateIds.length,
      skippedCount: 0,
      importedIds: [...input.candidateIds],
      warnings: ["Imported hook pre-commit-guard starts as Untrusted"],
    })
  );
}

function buildRpcHandlers(discoveryGranted: boolean): Readonly<Record<number, RpcHandler>> {
  return {
    [ClefOp.PLUGINS_LIST]: () => makePluginsListPayload(),
    [ClefOp.PLUGINS_INSTALL]: (req) => makePluginInstallPayload(req),
    [ClefOp.PLUGINS_UPDATE]: (req) => makePluginUpdatePayload(req),
    [ClefOp.PLUGINS_TOGGLE]: (req) => makePluginTogglePayload(req),
    [ClefOp.PLUGINS_REMOVE]: (req) => makePluginRemovePayload(req),
    [ClefOp.CONFIG_IMPORT_PREVIEW]: () => makeConfigPreviewPayload(discoveryGranted),
    [ClefOp.CONFIG_IMPORT_APPLY]: (req) => makeConfigApplyPayload(req),
  };
}

function makeStageCGraph(options: StageCMockOptions = {}) {
  const discoveryGranted = options.discoveryGranted ?? true;
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  const handlers = buildRpcHandlers(discoveryGranted);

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
        sentRequests.push(req);
        const handler = handlers[req.op];
        if (handler) {
          respond(req.reqId, handler(req));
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

  const graph = createObjectGraph({ native, capabilities });
  return { graph, sentRequests };
}

describe("Stage C signed plugin marketplace and config importer", () => {
  it("renders signed plugin cards, installs with consent, re-consents on access growth, renders declarative panels, and toggles or removes", async () => {
    const { graph, sentRequests } = makeStageCGraph();

    const view = render(
      <StaveProvider graph={graph}>
        <MarketSubView />
      </StaveProvider>
    );

    expect(view.getByText("No extensions available yet.")).toBeTruthy();

    fireEvent.click(view.getByTestId("solir-market-tab-plugins"));
    await waitFor(() => {
      expect(view.getByText("Solir Metrics")).toBeTruthy();
    });

    expect(view.getByText("Verified")).toBeTruthy();
    expect(view.getByText("abcdef0123456789")).toBeTruthy();
    expect(view.queryByTestId("solir-plugin-panels-section")).toBeNull();

    fireEvent.click(view.getByText("Install"));
    await waitFor(() => {
      expect(view.getByText("Update requests additional permissions")).toBeTruthy();
    });

    const installReq = sentRequests.find((r) => r.op === ClefOp.PLUGINS_INSTALL);
    expect(installReq).toBeTruthy();
    const decodedInstall = fromBinary(PluginInstallRequestSchema, installReq!.payload);
    expect(decodedInstall.pluginId).toBe("plug-metrics");
    expect(decodedInstall.consentFingerprint).toBe("abcdef0123456789fedcba9876543210");

    expect(view.getByText("v1.1.0")).toBeTruthy();
    expect(view.getByText("network_egress")).toBeTruthy();
    expect(view.getByTestId("solir-plugin-panels-section")).toBeTruthy();
    expect(view.getByText("Active Extension Views")).toBeTruthy();
    expect(view.getByText("Live Build Metrics")).toBeTruthy();
    expect(view.getByText("workbench_tab")).toBeTruthy();
    expect(view.getByText("export_csv")).toBeTruthy();

    fireEvent.click(view.getByText("Approve & Update"));
    await waitFor(() => {
      expect(view.queryByText("Update requests additional permissions")).toBeNull();
    });

    const updateReq = sentRequests.find((r) => r.op === ClefOp.PLUGINS_UPDATE);
    expect(updateReq).toBeTruthy();
    const decodedUpdate = fromBinary(PluginUpdateRequestSchema, updateReq!.payload);
    expect(decodedUpdate.reconsentApproved).toBe(true);
    expect(decodedUpdate.consentFingerprint).toBe("abcdef0123456789fedcba9876543210");

    fireEvent.click(view.getByRole("switch", { name: "Solir Metrics" }));
    await waitFor(() => {
      expect(view.queryByTestId("solir-plugin-panels-section")).toBeNull();
    });
    expect(sentRequests.some((r) => r.op === ClefOp.PLUGINS_TOGGLE)).toBe(true);

    fireEvent.click(view.getByText("Remove"));
    await waitFor(() => {
      expect(view.getByText("No extensions available yet.")).toBeTruthy();
    });
    expect(sentRequests.some((r) => r.op === ClefOp.PLUGINS_REMOVE)).toBe(true);

    graph.dispose();
  });

  it("renders Skills & MCP tab empty state cleanly", () => {
    const { graph } = makeStageCGraph();

    const view = render(
      <StaveProvider graph={graph}>
        <MarketSubView />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-market-tab-skills"));
    expect(view.getByText("No MCP servers or skills installed yet.")).toBeTruthy();
    expect(
      view.getByText("Registered MCP servers and local skill bundles will appear here.")
    ).toBeTruthy();

    graph.dispose();
  });

  it("scans local Claude Code and Codex configs, highlights Needs Trust on hooks, and applies selected imports", async () => {
    const { graph, sentRequests } = makeStageCGraph({ discoveryGranted: true });

    const view = render(
      <StaveProvider graph={graph}>
        <MarketSubView />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-market-tab-import"));
    expect(view.getByText("Import from Claude Code or Codex")).toBeTruthy();
    expect(
      view.getByText("Scan to preview your existing instructions, skills, tools, and scripts.")
    ).toBeTruthy();

    fireEvent.click(view.getByText("Scan Local Setup"));
    await waitFor(() => {
      expect(view.getByText("CLAUDE.md")).toBeTruthy();
      expect(view.getByText("pre-commit-guard")).toBeTruthy();
    });

    const previewReq = sentRequests.find((r) => r.op === ClefOp.CONFIG_IMPORT_PREVIEW);
    expect(previewReq).toBeTruthy();
    const decodedPreview = fromBinary(ConfigImportPreviewRequestSchema, previewReq!.payload);
    expect(decodedPreview.sources).toEqual(["claude", "codex"]);

    expect(view.getByText("Requires Approval")).toBeTruthy();
    expect(view.getByText("agents_md")).toBeTruthy();
    expect(view.getByText("hook")).toBeTruthy();

    fireEvent.click(view.getByRole("checkbox", { name: "pre-commit-guard" }));
    fireEvent.click(view.getByText("Import Selected"));

    await waitFor(() => {
      expect(view.getByText("Imported 1 item(s).")).toBeTruthy();
    });

    const applyReq = sentRequests.find((r) => r.op === ClefOp.CONFIG_IMPORT_APPLY);
    expect(applyReq).toBeTruthy();
    const decodedApply = fromBinary(ConfigImportApplyRequestSchema, applyReq!.payload);
    expect(decodedApply.candidateIds).toEqual(["cand-hook"]);

    expect(view.getByText("Imported")).toBeTruthy();
    expect(view.getByText("Imported hook pre-commit-guard starts as Untrusted")).toBeTruthy();

    graph.dispose();
  });

  it("displays Host Discovery notice when discovery permission has not been granted", async () => {
    const { graph } = makeStageCGraph({ discoveryGranted: false });

    const view = render(
      <StaveProvider graph={graph}>
        <MarketSubView />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-market-tab-import"));
    fireEvent.click(view.getByText("Scan Local Setup"));

    await waitFor(() => {
      expect(
        view.getByText(
          "Turn on Local Discovery in Safety & Isolation settings to scan your existing setup."
        )
      ).toBeTruthy();
    });

    graph.dispose();
  });

  it("renders distinct accessible brand logos for all built-in catalog plugins and generic fallback", () => {
    const { graph } = makeStageCGraph();
    const cases: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly brand: string;
    }> = [
      { id: "solir.github", name: "GitHub / GHE", brand: "github" },
      { id: "solir.slack", name: "Slack", brand: "slack" },
      { id: "solir.feishu", name: "Feishu (Lark CN)", brand: "feishu" },
      { id: "solir.lark", name: "Lark (Global)", brand: "lark" },
      { id: "solir.git-worktree-lens", name: "Git Worktree Lens", brand: "git-worktree-lens" },
      { id: "solir.benchmark-runner", name: "Benchmark Runner", brand: "benchmark-runner" },
      {
        id: "solir.security-posture-card",
        name: "Security Posture Card",
        brand: "security-posture-card",
      },
      { id: "custom.acme", name: "Acme Extension", brand: "generic" },
    ];

    const view = render(
      <StaveProvider graph={graph}>
        <div>
          {cases.map((entry) => (
            <MarketPluginCard
              key={entry.id}
              plugin={{
                id: entry.id,
                name: entry.name,
                version: "1.0.0",
                description: "Built-in catalog item",
                author: "Solir Core",
                installed: false,
                enabled: false,
                signatureVerified: true,
                signatureScheme: "Ed25519+ML-DSA-87",
                permissionFingerprint: "abcdef0123456789fedcba9876543210",
                capabilities: ["workspace_read"],
                pendingCapabilities: [],
                updateGrowsAccess: false,
                panels: [],
                configSchema: [],
                configValues: {},
              }}
            />
          ))}
        </div>
      </StaveProvider>
    );

    for (const entry of cases) {
      const card = view.getByTestId(`solir-plugin-card-${entry.id}`);
      const iconHost = card.querySelector(`[data-plugin-icon="${entry.brand}"]`);
      expect(iconHost).toBeTruthy();
      const svg = iconHost?.querySelector("svg");
      expect(svg).toBeTruthy();
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
    }

    graph.dispose();
  });
});
