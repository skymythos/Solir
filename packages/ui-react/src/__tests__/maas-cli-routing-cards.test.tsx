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

function makeBootstrapPayload(opts: {
  readonly claudeMode: "native" | "maas";
  readonly assignedModels: readonly string[];
}) {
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
        { id: "codex", name: "Codex", found: true, enabled: true },
        { id: "claude", name: "Claude Code", found: true, enabled: true },
        { id: "pi", name: "Pi", found: false, enabled: false },
        { id: "dsh", name: "DeepSeek", found: false, enabled: false },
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

function makeTestGraph(opts: {
  readonly claudeMode: "native" | "maas";
  readonly assignedModels: readonly string[];
}) {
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
  it("renders all 4 assistants with brand icons inside a container-query 2-column grid", async () => {
    const graph = makeTestGraph({ claudeMode: "native", assignedModels: [] });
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

    expect(view.container.textContent).toContain("Codex");
    expect(view.container.textContent).toContain("Claude Code");
    expect(view.container.textContent).toContain("Pi");
    expect(view.container.textContent).toContain("DeepSeek");

    view.unmount();
    graph.dispose();
  });

  it("hides default model selects in native mode", async () => {
    const graph = makeTestGraph({ claudeMode: "native", assignedModels: ["claude-sonnet-4-6"] });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    expect(view.queryByLabelText("Claude Code default model")).toBeNull();
    expect(view.queryByLabelText("Codex default model")).toBeNull();

    view.unmount();
    graph.dispose();
  });

  it("renders default model select and assigned count when routed to an enabled MaaS provider", async () => {
    const graph = makeTestGraph({
      claudeMode: "maas",
      assignedModels: ["claude-opus-4-6", "claude-sonnet-4-6"],
    });
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <MaasCliRoutingCards />
      </StaveProvider>
    );

    const modelTrigger = view.getByLabelText("Claude Code default model");
    expect(modelTrigger).not.toBeNull();
    expect(view.container.textContent).toContain("2 assigned");

    view.unmount();
    graph.dispose();
  });
});
