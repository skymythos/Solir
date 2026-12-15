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
  PluginRunActionRequestSchema,
  PluginRunActionResponseSchema,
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
import { A2UI_BASIC_CATALOG_ID, createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { SidebarContent } from "../components/SidebarContent";
import { SettingsPage } from "../components/settings/SettingsPage";
import { WorkbenchTabBody } from "../components/workbench/WorkbenchTabBody";
import { MarketPluginCard } from "../components/workspace/MarketPluginCard";
import { PluginSlotPanels } from "../components/workspace/MarketPluginPanelRenderer";
import { MarketSubView } from "../components/workspace/MarketSubView";

afterEach(cleanup);

interface StageCMockOptions {
  readonly discoveryGranted?: boolean;
  readonly pluginsListPayload?: Uint8Array;
  readonly onPluginRunAction?: (req: RpcRequest) => Uint8Array;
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

const LIVE_A2UI_SURFACE_JSON = JSON.stringify({
  version: "1.0",
  createSurface: {
    surfaceId: "surf-metrics-live",
    catalogId: A2UI_BASIC_CATALOG_ID,
    components: [
      { id: "root", component: "Column", children: ["summaryText", "applyBtn"] },
      { id: "summaryText", component: "Text", text: "Cache hit rate: 98.4%" },
      {
        id: "applyBtn",
        component: "Button",
        variant: "primary",
        child: "applyLbl",
        action: {
          event: {
            name: "flush_cache",
            context: { target: { "@path": "/cache/tier" } },
          },
        },
      },
      { id: "applyLbl", component: "Text", text: "Flush Cache" },
    ],
    dataModel: { cache: { tier: "l1" } },
  },
});

function makeDefaultPluginRunActionPayload(req: RpcRequest): Uint8Array {
  const input = fromBinary(PluginRunActionRequestSchema, req.payload);
  if (input.action === "export_csv") {
    return toBinary(
      PluginRunActionResponseSchema,
      create(PluginRunActionResponseSchema, {
        pluginId: input.pluginId,
        panelId: input.panelId,
        action: input.action,
        exitCode: 1,
        stdout: "metric,value\ncache_hit,0.984",
        stderr: "permission denied writing csv",
        a2uiSurfaceJson: "",
        durationMs: 28n,
      })
    );
  }
  return toBinary(
    PluginRunActionResponseSchema,
    create(PluginRunActionResponseSchema, {
      pluginId: input.pluginId,
      panelId: input.panelId,
      action: input.action,
      exitCode: 0,
      stdout: "metrics refreshed",
      stderr: "",
      a2uiSurfaceJson: LIVE_A2UI_SURFACE_JSON,
      durationMs: 42n,
    })
  );
}

function buildRpcHandlers(options: StageCMockOptions): Readonly<Record<number, RpcHandler>> {
  const discoveryGranted = options.discoveryGranted ?? true;
  return {
    [ClefOp.PLUGINS_LIST]: () => options.pluginsListPayload ?? makePluginsListPayload(),
    [ClefOp.PLUGINS_INSTALL]: (req) => makePluginInstallPayload(req),
    [ClefOp.PLUGINS_UPDATE]: (req) => makePluginUpdatePayload(req),
    [ClefOp.PLUGINS_TOGGLE]: (req) => makePluginTogglePayload(req),
    [ClefOp.PLUGINS_REMOVE]: (req) => makePluginRemovePayload(req),
    [ClefOp.PLUGINS_RUN_ACTION]: (req) => {
      if (options.onPluginRunAction) return options.onPluginRunAction(req);
      return makeDefaultPluginRunActionPayload(req);
    },
    [ClefOp.CONFIG_IMPORT_PREVIEW]: () => makeConfigPreviewPayload(discoveryGranted),
    [ClefOp.CONFIG_IMPORT_APPLY]: (req) => makeConfigApplyPayload(req),
  };
}

function makeStageCGraph(options: StageCMockOptions = {}) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  const handlers = buildRpcHandlers(options);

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
    expect(view.getByText("Import from Installed Assistants & IDEs")).toBeTruthy();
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
    expect(decodedPreview.sources).toEqual(["claude", "codex", "antigravity", "desktop"]);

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

  it("dispatches plugins.runAction from panel buttons, renders live A2UI surface via A2uiSurfaceBlock, and renders stdout output", async () => {
    const { graph, sentRequests } = makeStageCGraph();

    const view = render(
      <StaveProvider graph={graph}>
        <MarketSubView />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-market-tab-plugins"));
    await waitFor(() => {
      expect(view.getByText("Install")).toBeTruthy();
    });

    fireEvent.click(view.getByText("Install"));
    await waitFor(() => {
      expect(
        view.getByTestId("solir-plugin-action-plug-metrics-panel-metrics-refresh")
      ).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-plugin-action-plug-metrics-panel-metrics-refresh"));
    await waitFor(() => {
      expect(view.getByText("Cache hit rate: 98.4%")).toBeTruthy();
      expect(
        view.getByTestId("solir-plugin-stdout-plug-metrics-panel-metrics").textContent
      ).toContain("metrics refreshed");
    });

    const surfaceEl = view.container.querySelector('[data-a2ui-surface="surf-metrics-live"]');
    expect(surfaceEl).not.toBeNull();

    fireEvent.click(view.getByRole("button", { name: "Flush Cache" }));
    await waitFor(() => {
      const runReqs = sentRequests.filter((r) => r.op === ClefOp.PLUGINS_RUN_ACTION);
      expect(runReqs).toHaveLength(2);
    });

    const runReqs = sentRequests
      .filter((r) => r.op === ClefOp.PLUGINS_RUN_ACTION)
      .map((r) => fromBinary(PluginRunActionRequestSchema, r.payload));
    expect(runReqs[0]?.action).toBe("refresh");
    expect(runReqs[1]?.action).toBe("flush_cache");
    expect(runReqs[1]?.payloadJson).toBe('{"target":"l1"}');

    fireEvent.click(view.getByTestId("solir-plugin-action-plug-metrics-panel-metrics-export_csv"));
    await waitFor(() => {
      expect(
        view.getByTestId("solir-plugin-stdout-plug-metrics-panel-metrics").textContent
      ).toContain("metric,value");
      expect(
        view.getByTestId("solir-plugin-stderr-plug-metrics-panel-metrics").textContent
      ).toContain("permission denied writing csv");
      expect(view.getByText("Failed (exit 1)")).toBeTruthy();
    });

    graph.dispose();
  });

  it("renders PluginSlotPanels only for matching enabled slot and mounts across SidebarContent, WorkbenchTabBody, and SettingsPage", async () => {
    const multiSlotPayload = toBinary(
      PluginsListResponseSchema,
      create(PluginsListResponseSchema, {
        plugins: [
          {
            id: "plug-bench",
            name: "Benchmark Runner",
            version: "1.0.0",
            description: "Sidebar bench runner",
            author: "Solir",
            installed: true,
            enabled: true,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: "fp-bench",
            capabilities: ["workspace_read"],
            panels: [
              {
                id: "bench-side",
                title: "Benchmarks",
                slot: "sidebar_tab",
                summary: "Run workspace benchmarks",
                a2uiSurfaceJson:
                  '{"surface":"sidebar_panel","title":"Benchmark Runner","views":["recent_runs"]}',
                actions: ["run_benchmark"],
              },
            ],
          },
          {
            id: "plug-worktree",
            name: "Git Worktree Lens",
            version: "1.0.0",
            description: "Workbench lens",
            author: "Solir",
            installed: true,
            enabled: true,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: "fp-wt",
            capabilities: ["git_status"],
            panels: [
              {
                id: "wt-lens",
                title: "Worktree Lens",
                slot: "workbench_tab",
                summary: "Live worktree topology",
                a2uiSurfaceJson: "",
                actions: ["refresh_worktrees"],
              },
            ],
          },
          {
            id: "plug-posture",
            name: "Security Posture Card",
            version: "1.0.0",
            description: "Settings posture card",
            author: "Solir",
            installed: true,
            enabled: true,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: "fp-sec",
            capabilities: ["audit_read"],
            panels: [
              {
                id: "sec-card",
                title: "Security Posture",
                slot: "settings_card",
                summary: "Trust ledger summary",
                a2uiSurfaceJson: "",
                actions: ["refresh_posture"],
              },
            ],
          },
          {
            id: "plug-disabled",
            name: "Disabled Sidebar Plugin",
            version: "1.0.0",
            description: "Should not render",
            author: "Solir",
            installed: true,
            enabled: false,
            signatureVerified: true,
            signatureScheme: "Ed25519+ML-DSA-87",
            permissionFingerprint: "fp-off",
            capabilities: [],
            panels: [
              {
                id: "hidden-panel",
                title: "Hidden Sidebar Panel",
                slot: "sidebar_tab",
                summary: "Must not show when disabled",
                a2uiSurfaceJson: "",
                actions: ["noop"],
              },
            ],
          },
        ],
      })
    );

    const { graph, sentRequests } = makeStageCGraph({ pluginsListPayload: multiSlotPayload });

    const emptySlot = render(
      <StaveProvider graph={graph}>
        <PluginSlotPanels slot="sidebar_tab" projectId="proj-9" />
      </StaveProvider>
    );
    expect(emptySlot.container.firstChild).toBeNull();
    emptySlot.unmount();

    await graph.dispatcher.dispatch({ kind: "plugins.refresh" });

    const sidebarView = render(
      <StaveProvider graph={graph}>
        <SidebarContent />
      </StaveProvider>
    );
    expect(sidebarView.getByTestId("solir-plugin-slot-sidebar_tab")).toBeTruthy();
    expect(sidebarView.getByText("Benchmarks")).toBeTruthy();
    expect(sidebarView.getByText("recent_runs")).toBeTruthy();
    expect(sidebarView.queryByText("Worktree Lens")).toBeNull();
    expect(sidebarView.queryByText("Security Posture")).toBeNull();
    expect(sidebarView.queryByText("Hidden Sidebar Panel")).toBeNull();

    fireEvent.click(
      sidebarView.getByTestId("solir-plugin-action-plug-bench-bench-side-run_benchmark")
    );
    await waitFor(() => {
      expect(sentRequests.some((r) => r.op === ClefOp.PLUGINS_RUN_ACTION)).toBe(true);
    });
    sidebarView.unmount();

    const wbView = render(
      <StaveProvider graph={graph}>
        <WorkbenchTabBody
          tab={{ id: "tab-p2p", kind: "p2p", title: "P2P", order: 0, projectId: "proj-wb" }}
          supportsDesktopSlots={false}
          onCloseSideChat={() => {}}
        />
      </StaveProvider>
    );
    expect(wbView.getByTestId("solir-plugin-slot-workbench_tab")).toBeTruthy();
    expect(wbView.getByText("Worktree Lens")).toBeTruthy();
    expect(wbView.queryByText("Benchmarks")).toBeNull();
    wbView.unmount();

    const settingsView = render(
      <StaveProvider graph={graph}>
        <SettingsPage />
      </StaveProvider>
    );
    expect(settingsView.getByTestId("solir-plugin-slot-settings_card")).toBeTruthy();
    expect(settingsView.getByText("Security Posture")).toBeTruthy();
    expect(settingsView.queryByText("Benchmarks")).toBeNull();
    settingsView.unmount();

    graph.dispose();
  });
});
