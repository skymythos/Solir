import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { MaasCliRoutingCards } from "../components/settings/MaasCliRoutingCards";
import { StaveProvider } from "../primitives/StaveContext";

afterEach(cleanup);

type BootstrapOpts = {
  readonly installedIds: readonly string[];
  readonly claudeMode: "native" | "maas";
  readonly assignedModels: readonly string[];
};

function makeBootstrapPayload(opts: BootstrapOpts) {
  const installedSet = new Set(opts.installedIds);
  const cliRouting: Record<
    string,
    { cli: string; mode: string; providerId: string; providerName: string; defaultModel: string }
  > = {};
  if (opts.claudeMode === "maas") {
    cliRouting.claude = {
      cli: "claude",
      mode: "maas",
      providerId: "prov-apigo",
      providerName: "ApiGo",
      defaultModel: opts.assignedModels[0] ?? "",
    };
  }

  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      daemonPublicKeyHex: "aa",
      clis: [
        {
          id: "codex",
          name: "Codex",
          found: installedSet.has("codex"),
          enabled: installedSet.has("codex"),
        },
        {
          id: "claude",
          name: "Claude Code",
          found: installedSet.has("claude"),
          enabled: installedSet.has("claude"),
        },
        {
          id: "pi",
          name: "Pi",
          found: installedSet.has("pi"),
          enabled: installedSet.has("pi"),
        },
        {
          id: "dsh",
          name: "DeepSeek",
          found: installedSet.has("dsh"),
          enabled: installedSet.has("dsh"),
        },
      ],
      maas: {
        providers: [
          {
            id: "prov-apigo",
            name: "ApiGo",
            baseUrl: "https://api.apigo.ai",
            connectorType: "apigo",
            gatewayKind: "apigo",
            enabled: true,
            cliAssignments: {
              claude: { levels: [...opts.assignedModels] },
            },
          },
        ],
        cliRouting,
      },
    })
  );
}

function makeTestGraph(opts: BootstrapOpts) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op !== ClefOp.SESSION_BOOTSTRAP) continue;
        const resBytes = encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
          reqId: req.reqId,
          ok: true,
          payload: makeBootstrapPayload(opts),
        });
        const ab = toArrayBuffer(resBytes);
        for (const cb of listeners) cb(ab);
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
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return createObjectGraph({ native, capabilities });
}

describe("MaasCliRoutingCards", () => {
  it("hides uninstalled assistants and renders only installed ones with brand icons", async () => {
    const graph = makeTestGraph({
      installedIds: ["codex", "claude"],
      claudeMode: "native",
      assignedModels: [],
    });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    const cards = view.container.querySelectorAll("article");
    expect(cards.length).toBe(2);

    expect(view.container.querySelector('[data-cli-icon="codex"]')).not.toBeNull();
    expect(view.container.querySelector('[data-cli-icon="claude"]')).not.toBeNull();
    expect(view.container.querySelector('[data-cli-icon="pi"]')).toBeNull();
    expect(view.container.querySelector('[data-cli-icon="dsh"]')).toBeNull();

    expect(view.container.textContent).toContain("Codex");
    expect(view.container.textContent).toContain("Claude Code");
    expect(view.container.textContent).not.toContain("Pi");
    expect(view.container.textContent).not.toContain("DeepSeek");

    view.unmount();
    graph.dispose();
  });

  it("renders all 4 assistants with brand icons inside a container-query 2-column grid when all are installed", async () => {
    const graph = makeTestGraph({
      installedIds: ["codex", "claude", "pi", "dsh"],
      claudeMode: "native",
      assignedModels: [],
    });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    const section = view.container.querySelector("section");
    expect(section?.className).toContain("@container");
    const grid = section?.querySelector("div");
    expect(grid?.className).toContain("@[540px]:grid-cols-2");

    const cards = view.container.querySelectorAll("article");
    expect(cards.length).toBe(4);

    for (const cliId of ["codex", "claude", "pi", "dsh"]) {
      const icon = view.container.querySelector(`[data-cli-icon="${cliId}"]`);
      expect(icon).not.toBeNull();
      expect(icon?.querySelector("svg")).not.toBeNull();
    }

    view.unmount();
    graph.dispose();
  });

  it("renders nothing when no assistants are installed", async () => {
    const graph = makeTestGraph({
      installedIds: [],
      claudeMode: "native",
      assignedModels: [],
    });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    expect(view.container.querySelector("section")).toBeNull();

    view.unmount();
    graph.dispose();
  });

  it("uses a single-column layout without right border when only one assistant is installed", async () => {
    const graph = makeTestGraph({
      installedIds: ["claude"],
      claudeMode: "native",
      assignedModels: [],
    });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    const section = view.container.querySelector("section");
    const grid = section?.querySelector("div");
    expect(grid?.className).not.toContain("@[540px]:grid-cols-2");

    const cards = view.container.querySelectorAll("article");
    expect(cards.length).toBe(1);
    expect(cards[0]?.className).not.toContain("border-r");

    view.unmount();
    graph.dispose();
  });

  it("hides default model selects in native mode and shows them in MaaS mode", async () => {
    const nativeGraph = makeTestGraph({
      installedIds: ["codex", "claude"],
      claudeMode: "native",
      assignedModels: ["claude-sonnet-4-6"],
    });
    await act(async () => {
      await nativeGraph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const nativeView = render(
      <StaveProvider graph={nativeGraph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    expect(nativeView.queryByLabelText("Claude Code default model")).toBeNull();
    expect(nativeView.queryByLabelText("Codex default model")).toBeNull();
    nativeView.unmount();
    nativeGraph.dispose();

    const maasGraph = makeTestGraph({
      installedIds: ["codex", "claude"],
      claudeMode: "maas",
      assignedModels: ["claude-opus-4-6", "claude-sonnet-4-6"],
    });
    await act(async () => {
      await maasGraph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const maasView = render(
      <StaveProvider graph={maasGraph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    expect(maasView.getByLabelText("Claude Code default model")).not.toBeNull();
    expect(maasView.container.textContent).toContain("2 assigned");
    maasView.unmount();
    maasGraph.dispose();
  });
});
