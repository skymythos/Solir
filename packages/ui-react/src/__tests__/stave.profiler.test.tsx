import { Profiler } from "react";
import { describe, expect, it } from "vitest";
import { act, render } from "@testing-library/react";
import type { StreamBlock } from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { SolirWorkspace, StaveProvider, StreamBlockRow } from "../index";

function makeGraphWithBlocks(blocks: readonly StreamBlock[]) {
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
    link: {
      async send() {},
      onFrame: () => () => {},
    },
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
          signatureHex: "sig-ok-123",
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
  return createObjectGraph({
    native,
    capabilities,
    seedBlocks: { s1: blocks },
  });
}

describe("INV-07 React.Profiler Atomic Block Subscription", () => {
  it("streaming 50 token deltas into active block causes 0 re-renders on historical block", () => {
    const graph = makeGraphWithBlocks([
      {
        id: "blk-history",
        sessionId: "s1",
        role: "assistant",
        kind: "text",
        content: "Immutable historical block.",
        createdAt: "2026-12-09T00:00:00Z",
      },
      {
        id: "blk-active",
        sessionId: "s1",
        role: "assistant",
        kind: "text",
        content: "",
        streaming: true,
        createdAt: "2026-12-09T00:00:01Z",
      },
    ]);

    let historyRenders = 0;
    let activeRenders = 0;

    render(
      <StaveProvider graph={graph}>
        <Profiler
          id="history"
          onRender={() => {
            historyRenders += 1;
          }}
        >
          <StreamBlockRow blockId="blk-history" />
        </Profiler>
        <Profiler
          id="active"
          onRender={() => {
            activeRenders += 1;
          }}
        >
          <StreamBlockRow blockId="blk-active" />
        </Profiler>
      </StaveProvider>
    );

    expect(historyRenders).toBe(1);
    expect(activeRenders).toBe(1);

    for (let i = 1; i <= 50; i += 1) {
      act(() => {
        graph.applyEnvelope({
          sessionId: "s1",
          epoch: 1,
          seq: i,
          type: "block.delta",
          blockId: "blk-active",
          blockKind: "text",
          payload: { delta: `chunk-${i} ` },
          createdAt: "2026-12-09T00:00:02Z",
        });
      });
    }

    expect(historyRenders).toBe(1);
    expect(activeRenders).toBeGreaterThan(1);
    graph.dispose();
  });

  it("mounts full SolirWorkspace cleanly without useSyncExternalStore snapshot loop", () => {
    const graph = makeGraphWithBlocks([]);
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    expect(view.container.textContent).toContain("Solir");
    view.unmount();
    graph.dispose();
  });

  it("updating an A2UI block local dataModel causes 0 re-renders on historical StreamBlockRow", async () => {
    const graph = makeGraphWithBlocks([
      {
        id: "blk-history-1",
        sessionId: "s1",
        role: "assistant",
        kind: "text",
        content: "Immutable historical block.",
        createdAt: "2026-12-09T00:00:00Z",
      },
      {
        id: "blk-a2ui-active",
        sessionId: "s1",
        role: "assistant",
        kind: "a2ui",
        content: JSON.stringify({
          version: "1.0",
          createSurface: {
            surfaceId: "surf-prof",
            components: [
              { id: "root", component: "TextField", label: "Note", value: { "@path": "/note" } },
            ],
            dataModel: { note: "v1" },
          },
        }),
        createdAt: "2026-12-09T00:00:01Z",
      },
    ]);

    let historyRenders = 0;
    let a2uiRenders = 0;

    render(
      <StaveProvider graph={graph}>
        <Profiler
          id="history-a2ui"
          onRender={() => {
            historyRenders += 1;
          }}
        >
          <StreamBlockRow blockId="blk-history-1" />
        </Profiler>
        <Profiler
          id="a2ui-active"
          onRender={() => {
            a2uiRenders += 1;
          }}
        >
          <StreamBlockRow blockId="blk-a2ui-active" />
        </Profiler>
      </StaveProvider>
    );

    expect(historyRenders).toBe(1);
    expect(a2uiRenders).toBe(1);

    await act(async () => {
      await graph.dispatcher.dispatch({
        kind: "a2ui.setDataValue",
        blockId: "blk-a2ui-active",
        path: "/note",
        value: "v2",
      });
    });

    expect(historyRenders).toBe(1);
    expect(a2uiRenders).toBeGreaterThan(1);
    graph.dispose();
  });
});
