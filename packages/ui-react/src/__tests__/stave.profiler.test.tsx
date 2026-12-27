import { Profiler, useEffect, useRef } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { act, cleanup, render } from "@testing-library/react";
import type { BlockStructuralDescriptor, StreamBlock } from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { AutoScrollViewport, scrollViewportToBlock } from "../primitives/AutoScrollViewport";
import { VirtualizedMessageList } from "../primitives/VirtualizedMessageList";
import { SolirWorkspace, StaveProvider, useSlice } from "../index";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";

const EMPTY_DESCRIPTORS: readonly BlockStructuralDescriptor[] = Object.freeze([]);

afterEach(cleanup);

function makeGraphWithBlocks(blocks: readonly StreamBlock[], sessionId = "s1") {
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
    seedBlocks: { [sessionId]: blocks },
  });
}

function buildLongSessionBlocks(sessionId: string, count: number): StreamBlock[] {
  const blocks: StreamBlock[] = [];
  for (let i = 0; i < count; i += 1) {
    let role: StreamBlock["role"] = "assistant";
    if (i % 2 === 0) role = "user";
    blocks.push({
      id: `blk-${i}`,
      sessionId,
      role,
      kind: "text",
      content: `Message body ${i}`,
      streaming: i === 1,
      createdAt: "2026-12-14T11:00:00Z",
    });
  }
  return blocks;
}

function VirtualizedProfilerHarness({
  sessionId,
  onListRender,
  onBlockRender,
  onViewportReady,
}: {
  readonly sessionId: string;
  readonly onListRender: () => void;
  readonly onBlockRender: (blockId: string) => void;
  readonly onViewportReady: (el: HTMLDivElement | null) => void;
}) {
  onListRender();
  const descriptors = useSlice((s) => s.blockDescriptorsBySession[sessionId] ?? EMPTY_DESCRIPTORS);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onViewportReady(viewportRef.current);
  }, [onViewportReady]);

  return (
    <AutoScrollViewport viewportRef={viewportRef} className="h-[600px]">
      <VirtualizedMessageList
        items={descriptors}
        viewportRef={viewportRef}
        getItemKey={(d) => d.id}
        getItemBlockIds={(d) => [d.id]}
        renderItem={(d) => (
          <Profiler
            id={d.id}
            onRender={() => {
              onBlockRender(d.id);
            }}
          >
            <StreamBlockRow blockId={d.id} />
          </Profiler>
        )}
      />
    </AutoScrollViewport>
  );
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

  it("virtualizes 500 messages in DOM with 0 historical re-renders on streaming deltas and jumps to off-screen blocks", () => {
    const originalClientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight"
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 600;
      },
    });

    const sid = "sess-solir-welcome";
    const graph = makeGraphWithBlocks(buildLongSessionBlocks(sid, 500), sid);
    let listRenders = 0;
    const blockRenders = new Map<string, number>();
    let viewportEl: HTMLDivElement | null = null;

    try {
      const view = render(
        <StaveProvider graph={graph}>
          <VirtualizedProfilerHarness
            sessionId={sid}
            onListRender={() => {
              listRenders += 1;
            }}
            onBlockRender={(id) => {
              blockRenders.set(id, (blockRenders.get(id) ?? 0) + 1);
            }}
            onViewportReady={(el) => {
              viewportEl = el;
            }}
          />
        </StaveProvider>
      );

      const listContainer = view.getByTestId("solir-virtualized-message-list");
      expect(listContainer.getAttribute("data-virtualized")).toBe("true");
      const renderedRows = view.container.querySelectorAll("[data-block-id]");
      expect(renderedRows.length).toBeGreaterThan(0);
      expect(renderedRows.length).toBeLessThan(40);
      expect(view.container.querySelector('[data-block-id="blk-450"]')).toBeNull();

      const listRendersBefore = listRenders;
      const history0Before = blockRenders.get("blk-0") ?? 0;
      const history2Before = blockRenders.get("blk-2") ?? 0;
      const active1Before = blockRenders.get("blk-1") ?? 0;
      expect(history0Before).toBeGreaterThan(0);
      expect(active1Before).toBeGreaterThan(0);

      for (let i = 1; i <= 50; i += 1) {
        act(() => {
          graph.applyEnvelope({
            sessionId: sid,
            epoch: 1,
            seq: i,
            type: "block.delta",
            blockId: "blk-1",
            blockKind: "text",
            payload: { delta: `tok-${i} ` },
            createdAt: "2026-12-14T11:01:00Z",
          });
        });
      }

      expect(listRenders).toBe(listRendersBefore);
      expect(blockRenders.get("blk-0")).toBe(history0Before);
      expect(blockRenders.get("blk-2")).toBe(history2Before);
      expect(blockRenders.get("blk-1")).toBeGreaterThan(active1Before);
      expect(view.container.querySelector('[data-block-id="blk-1"]')?.textContent).toContain(
        "tok-50"
      );

      if (viewportEl) {
        Object.defineProperty(viewportEl, "scrollHeight", {
          configurable: true,
          value: 60_000,
        });
      }
      let jumped = false;
      act(() => {
        jumped = scrollViewportToBlock(viewportEl, "blk-450", true);
      });
      expect(jumped).toBe(true);
      expect(view.container.querySelector('[data-block-id="blk-450"]')).not.toBeNull();

      view.unmount();
    } finally {
      if (originalClientHeight) {
        Object.defineProperty(HTMLElement.prototype, "clientHeight", originalClientHeight);
      } else {
        delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
      }
      graph.dispose();
    }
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
