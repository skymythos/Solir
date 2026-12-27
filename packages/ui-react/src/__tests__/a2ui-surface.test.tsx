import { describe, expect, it } from "vite-plus/test";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionA2uiActionRequestSchema,
  SendPromptResponseSchema,
  toArrayBuffer,
  toBinary,
  type StreamBlock,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { A2UI_BASIC_CATALOG_ID, createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../index";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";

function createSurfaceTestGraph(ndjson: string) {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const submitted: { readonly actionName: string; readonly contextJson: string }[] = [];

  const link: LinkModule = {
    async send(frame) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op !== ClefOp.SESSION_A2UI_ACTION) continue;
        const parsed = fromBinary(SessionA2uiActionRequestSchema, req.payload);
        submitted.push({ actionName: parsed.actionName, contextJson: parsed.contextJson });
        const payload = toBinary(
          SendPromptResponseSchema,
          create(SendPromptResponseSchema, { runId: "run-ui-1", userEventSeq: 1n })
        );
        const out = toArrayBuffer(
          encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
            reqId: req.reqId,
            ok: true,
            payload,
          })
        );
        for (const cb of listeners) cb(out);
      }
    },
    onFrame: (cb) => {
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

  const block: StreamBlock = {
    id: "blk-a2ui-ui",
    sessionId: "s1",
    role: "assistant",
    kind: "a2ui",
    title: "Deploy Config",
    content: ndjson,
    meta: {
      surfaceId: "surf-ui",
      catalogId: A2UI_BASIC_CATALOG_ID,
      protocolVersion: "1.0",
    },
    createdAt: "2026-12-12T00:00:00Z",
  };

  const graph = createObjectGraph({
    native,
    capabilities,
    seedBlocks: { s1: [block] },
  });
  return { graph, submitted };
}

describe("A2UI v1.0 React catalog renderer", () => {
  it("renders standard Basic Catalog widgets, updates local dataModel, and dispatches Clef action", async () => {
    const ndjson = [
      JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "surf-ui",
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [
            {
              id: "root",
              component: "Column",
              children: ["card", "tabs", "itemsList", "secretBlocked", "unknownWidget"],
            },
            { id: "card", component: "Card", child: "formCol" },
            {
              id: "formCol",
              component: "Column",
              children: [
                "intro",
                "nameField",
                "notifyCheck",
                "tierPicker",
                "countSlider",
                "dateInput",
                "div",
                "submitBtn",
              ],
            },
            { id: "intro", component: "Text", text: "Configure release", variant: "caption" },
            {
              id: "nameField",
              component: "TextField",
              label: "Service",
              value: { "@path": "/cfg/name" },
            },
            {
              id: "notifyCheck",
              component: "CheckBox",
              label: "Notify team",
              value: { "@path": "/cfg/notify" },
            },
            {
              id: "tierPicker",
              component: "ChoicePicker",
              label: "Tier",
              variant: "mutuallyExclusive",
              value: { "@path": "/cfg/tier" },
              options: [
                { label: "Canary", value: "canary" },
                { label: "Prod", value: "prod" },
              ],
            },
            {
              id: "countSlider",
              component: "Slider",
              label: "Replicas",
              min: 1,
              max: 10,
              value: { "@path": "/cfg/replicas" },
            },
            {
              id: "dateInput",
              component: "DateTimeInput",
              label: "Release Date",
              enableDate: true,
              value: { "@path": "/cfg/date" },
            },
            { id: "div", component: "Divider", axis: "horizontal" },
            {
              id: "submitBtn",
              component: "Button",
              variant: "primary",
              child: "submitLbl",
              action: {
                event: {
                  name: "apply_release",
                  context: {
                    name: { "@path": "/cfg/name" },
                    notify: { "@path": "/cfg/notify" },
                    tier: { "@path": "/cfg/tier" },
                    replicas: { "@path": "/cfg/replicas" },
                  },
                },
              },
            },
            { id: "submitLbl", component: "Text", text: "Apply" },
            {
              id: "tabs",
              component: "Tabs",
              tabs: [
                { title: "Summary", child: "tabOneText" },
                { title: "Notes", child: "tabTwoText" },
              ],
            },
            { id: "tabOneText", component: "Text", text: "Tab one body" },
            { id: "tabTwoText", component: "Text", text: "Tab two body" },
            {
              id: "itemsList",
              component: "List",
              children: { componentId: "itemRow", path: "/items" },
            },
            { id: "itemRow", component: "Text", text: { "@path": "title" } },
            {
              id: "secretBlocked",
              component: "TextField",
              label: "Token",
              variant: "obscured",
              value: { "@path": "/cfg/token" },
            },
            { id: "unknownWidget", component: "ArbitraryHtmlEmbed" },
          ],
          dataModel: {
            cfg: {
              name: "api-gateway",
              notify: false,
              tier: ["canary"],
              replicas: 2,
              date: "2026-12-20",
              token: "",
            },
            items: [{ title: "Step A" }, { title: "Step B" }],
          },
        },
      }),
    ].join("\n");

    const { graph, submitted } = createSurfaceTestGraph(ndjson);
    render(
      <StaveProvider graph={graph}>
        <StreamBlockRow blockId="blk-a2ui-ui" />
      </StaveProvider>
    );

    expect(screen.getByText("Deploy Config")).toBeTruthy();
    expect(screen.getByText("Step A")).toBeTruthy();
    expect(screen.getByText("Step B")).toBeTruthy();
    expect(screen.getByText(/Sensitive input fields are blocked in A2UI/)).toBeTruthy();
    expect(screen.getByText(/Unsupported component: ArbitraryHtmlEmbed/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Service"), { target: { value: "solir-core" } });
    fireEvent.click(screen.getByLabelText("Notify team"));
    fireEvent.click(screen.getByRole("button", { name: "Prod" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await new Promise((r) => setTimeout(r, 10));
    expect(submitted).toEqual([
      {
        actionName: "apply_release",
        contextJson: '{"name":"solir-core","notify":true,"tier":["prod"],"replicas":2}',
      },
    ]);
    graph.dispose();
  });
});
