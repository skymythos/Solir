import { Profiler, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { StreamBlock } from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph, TIMELINE_BOOKMARKS_STORAGE_KEY } from "@solir/stave";
import { ConversationTimelineRail } from "../components/conversation/ConversationTimelineRail";
import { ChatMainCanvas } from "../components/workspace/WorkspaceSubViews";
import {
  buildConversationTurns,
  computeFisheyeTickStyle,
  stripInlineMarkdown,
} from "../lib/conversationTimeline";
import { AutoScrollViewport, DETACH_STICK_BOTTOM_EVENT } from "../primitives/AutoScrollViewport";
import { highlightVisible } from "../primitives/conversationHighlight";
import { StaveProvider } from "../primitives/StaveContext";

afterEach(() => {
  cleanup();
});

function makeTimelineGraph(
  sessionId: string,
  blocks: readonly StreamBlock[],
  backingStorage: Map<string, string> = new Map()
) {
  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: {
      getString: (key) => backingStorage.get(key) ?? null,
      setString: (key, value) => {
        backingStorage.set(key, value);
      },
      remove: (key) => {
        backingStorage.delete(key);
      },
    },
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

  return createObjectGraph({
    native,
    capabilities,
    seedBlocks: { [sessionId]: blocks },
  });
}

function makeSampleBlocks(sessionId: string): StreamBlock[] {
  return [
    {
      id: "u-1",
      sessionId,
      role: "user",
      kind: "text",
      content: "Check the **gateway** routing config",
      createdAt: "2026-12-12T10:00:00Z",
    },
    {
      id: "t-1",
      sessionId,
      role: "assistant",
      kind: "tool_call",
      title: "Read gateway.yaml",
      content: "ok",
      createdAt: "2026-12-12T10:00:01Z",
    },
    {
      id: "a-1",
      sessionId,
      role: "assistant",
      kind: "text",
      content: "## Summary\nUpdated route weights and verified health checks.",
      createdAt: "2026-12-12T10:00:02Z",
    },
    {
      id: "u-2",
      sessionId,
      role: "user",
      kind: "text",
      content: "Merge both architecture docs into one markdown",
      createdAt: "2026-12-12T10:01:00Z",
    },
    {
      id: "art-2",
      sessionId,
      role: "assistant",
      kind: "artifact",
      title: "View Lyra System Architecture (Merged Markdown)",
      content: "",
      meta: { filePath: "docs/lyra-merged.md" },
      createdAt: "2026-12-12T10:01:01Z",
    },
    {
      id: "a-2",
      sessionId,
      role: "assistant",
      kind: "text",
      content: "Combined **16 chapters** and 6 architecture diagrams into one file.",
      createdAt: "2026-12-12T10:01:02Z",
    },
  ];
}

it("keeps every visible match in its own row without Map.groupBy", ({ onTestFinished }) => {
  const sessionId = "sess-solir-welcome";
  const blocks = makeSampleBlocks(sessionId).map((block) => ({ ...block, content: "hit gap hit" }));
  const graph = makeTimelineGraph(sessionId, blocks);
  onTestFinished(() => graph.dispose());
  const viewport = document.createElement("div");
  for (const block of blocks) {
    const row = document.createElement("div");
    row.dataset.blockId = block.id;
    row.textContent = block.content;
    viewport.append(row);
  }
  const highlights = new Map<string, Set<Range>>();
  const browserMap = Object.defineProperty(class extends Map {}, "groupBy", { value: undefined });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("Map", browserMap);
  const hit = { epoch: 1, eventSeq: 1, length: 3, snippet: "hit" };
  const clear = highlightVisible(
    viewport,
    [
      { ...hit, blockId: "u-1", offset: 0 },
      { ...hit, blockId: "a-1", offset: 8 },
      { ...hit, blockId: "u-1", offset: 8 },
    ],
    graph.getState
  );
  const ranges = [...(highlights.get("solir-find-others") ?? [])];
  clear?.();
  expect(
    ranges.map((r) => [r.startContainer.parentElement?.dataset.blockId, r.startOffset])
  ).toEqual([
    ["u-1", 0],
    ["u-1", 8],
    ["a-1", 8],
  ]);
  expect(highlights.size).toBe(0);
});

function RailProfilerHarness({ blockIds }: { readonly blockIds: readonly string[] }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  return (
    <div>
      <div ref={viewportRef} />
      <ConversationTimelineRail blockIds={blockIds} viewportRef={viewportRef} />
    </div>
  );
}

describe("conversationTimeline pure helpers", () => {
  it("groups turns, resolves artifact/tool subtitle priority, and strips markdown", () => {
    const blocks = makeSampleBlocks("s1");
    const byId = Object.fromEntries(blocks.map((b) => [b.id, b]));
    const turns = buildConversationTurns(
      blocks.map((b) => b.id),
      byId
    );

    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({
      anchorBlockId: "u-1",
      previewBlockId: "a-1",
      promptTitle: "Check the gateway routing config",
      subtitle: "Read gateway.yaml",
    });
    expect(turns[1]).toMatchObject({
      anchorBlockId: "u-2",
      previewBlockId: "a-2",
      promptTitle: "Merge both architecture docs into one markdown",
      subtitle: "View Lyra System Architecture (Merged Markdown)",
    });
    expect(stripInlineMarkdown("### Title\n- **Bold** [link](https://x.test)", 80)).toBe(
      "Title Bold link"
    );
  });

  it("handles assistant-first sessions without crashing", () => {
    const firstBlock: StreamBlock = {
      id: "sys-1",
      sessionId: "s1",
      role: "assistant",
      kind: "text",
      title: "Welcome",
      content: "Ready to help.",
      createdAt: "2026-12-12T10:00:00Z",
    };
    const turns = buildConversationTurns(["sys-1"], { "sys-1": firstBlock });
    expect(turns).toHaveLength(1);
    expect(turns[0]?.promptTitle).toBe("Welcome");
  });

  it("computes symmetric fisheye widths peaking at focal index", () => {
    const focal = computeFisheyeTickStyle({
      index: 4,
      focalPosition: 4,
      isCurrent: false,
      isBookmarked: false,
    });
    const neighbor = computeFisheyeTickStyle({
      index: 3,
      focalPosition: 4,
      isCurrent: false,
      isBookmarked: false,
    });
    const far = computeFisheyeTickStyle({
      index: 0,
      focalPosition: 4,
      isCurrent: false,
      isBookmarked: false,
    });

    expect(focal.isFocal).toBe(true);
    expect(focal.widthPx).toBeGreaterThan(neighbor.widthPx);
    expect(neighbor.widthPx).toBeGreaterThan(far.widthPx);
    expect(far.widthPx).toBe(6);

    const idleCurrent = computeFisheyeTickStyle({
      index: 1,
      focalPosition: null,
      isCurrent: true,
      isBookmarked: false,
    });
    const idleBookmark = computeFisheyeTickStyle({
      index: 2,
      focalPosition: null,
      isCurrent: false,
      isBookmarked: true,
    });
    expect(idleCurrent.widthPx).toBeGreaterThan(idleBookmark.widthPx);
  });
});

describe("ConversationTimelineRail integration", () => {
  it("renders ticks, previews on hover, persists bookmarks, filters, and jumps without stick-bottom snapback", async () => {
    const sessionId = "sess-solir-welcome";
    const backing = new Map<string, string>();
    const blocks = makeSampleBlocks(sessionId);
    const graph = makeTimelineGraph(sessionId, blocks, backing);

    const { container } = render(
      <StaveProvider graph={graph}>
        <ChatMainCanvas />
      </StaveProvider>
    );

    const ticks = screen.getAllByTestId("solir-timeline-tick");
    expect(ticks).toHaveLength(2);
    const secondTick = ticks[1];
    if (!secondTick) throw new Error("Expected second timeline tick");

    fireEvent.pointerEnter(secondTick);
    const card = screen.getByTestId("solir-timeline-preview-card");
    expect(card.textContent).toContain("Merge both architecture docs into one markdown");
    expect(card.textContent).toContain("View Lyra System Architecture (Merged Markdown)");
    expect(card.textContent).toContain("Combined 16 chapters and 6 architecture diagrams");

    const bookmarkBtn = screen.getByTestId("solir-timeline-bookmark-btn");
    expect(bookmarkBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(bookmarkBtn);

    await waitFor(() => {
      expect(screen.getByTestId("solir-timeline-bookmark-btn").getAttribute("aria-pressed")).toBe(
        "true"
      );
    });
    expect(backing.get(TIMELINE_BOOKMARKS_STORAGE_KEY)).toBe(
      JSON.stringify({ [sessionId]: ["u-2"] })
    );

    const filterBtn = screen.getByTestId("solir-timeline-filter-btn");
    fireEvent.click(filterBtn);
    const filteredTicks = screen.getAllByTestId("solir-timeline-tick");
    expect(filteredTicks).toHaveLength(1);
    expect(filteredTicks[0]?.getAttribute("data-turn-block-id")).toBe("u-2");

    fireEvent.click(filterBtn);
    expect(screen.getAllByTestId("solir-timeline-tick")).toHaveLength(2);

    const viewportEl = container.querySelector(".overflow-y-auto") as HTMLDivElement;
    const scrollToMock = vi.fn();
    viewportEl.scrollTo = scrollToMock;
    const detachListener = vi.fn();
    viewportEl.addEventListener(DETACH_STICK_BOTTOM_EVENT, detachListener);

    const allTicksAfter = screen.getAllByTestId("solir-timeline-tick");
    const firstTickAfter = allTicksAfter[0];
    const secondTickAfter = allTicksAfter[1];
    if (!firstTickAfter || !secondTickAfter) throw new Error("Expected two timeline ticks");

    fireEvent.click(firstTickAfter);
    expect(detachListener).toHaveBeenCalledTimes(1);
    expect(scrollToMock).toHaveBeenCalledTimes(1);

    fireEvent.focus(secondTickAfter);
    expect(screen.getByTestId("solir-timeline-preview-card")).toBeTruthy();
    fireEvent.keyDown(secondTickAfter, { key: "Escape" });
    expect(screen.queryByTestId("solir-timeline-preview-card")).toBeNull();

    graph.dispose();
  });

  it("preserves INV-07 streaming isolation with 0 timeline re-renders on active token deltas", () => {
    const sessionId = "sess-solir-welcome";
    const blocks: StreamBlock[] = [
      {
        id: "u-1",
        sessionId,
        role: "user",
        kind: "text",
        content: "Stream response",
        createdAt: "2026-12-12T10:00:00Z",
      },
      {
        id: "a-active",
        sessionId,
        role: "assistant",
        kind: "text",
        content: "",
        streaming: true,
        createdAt: "2026-12-12T10:00:01Z",
      },
    ];
    const graph = makeTimelineGraph(sessionId, blocks);
    let railRenders = 0;

    render(
      <StaveProvider graph={graph}>
        <Profiler
          id="timeline-rail"
          onRender={() => {
            railRenders += 1;
          }}
        >
          <RailProfilerHarness blockIds={["u-1", "a-active"]} />
        </Profiler>
      </StaveProvider>
    );

    const baselineRenders = railRenders;
    act(() => {
      for (let i = 0; i < 20; i += 1) {
        graph.applyEnvelope({
          sessionId,
          epoch: 1,
          seq: i + 1,
          type: "block.delta",
          blockId: "a-active",
          blockKind: "text",
          payload: { delta: `tok-${i} ` },
          createdAt: "2026-12-12T10:00:02Z",
        });
      }
    });

    expect(railRenders).toBe(baselineRenders);
    graph.dispose();
  });
});

it("keeps following when the approval card changes the viewport between scroll events", () => {
  const sessionId = "sess-solir-welcome";
  const graph = makeTimelineGraph(sessionId, makeSampleBlocks(sessionId), new Map());
  render(
    <StaveProvider graph={graph}>
      <ChatMainCanvas />
    </StaveProvider>
  );
  const viewport = screen.getByTestId("solir-conversation-scroll");
  Object.defineProperties(viewport, {
    scrollHeight: { value: 1600, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  viewport.scrollTop = 1000;
  fireEvent.scroll(viewport);
  Object.defineProperty(viewport, "clientHeight", { value: 700 });
  viewport.scrollTop = 880;
  fireEvent.scroll(viewport);
  expect(screen.queryByTestId("solir-jump-to-bottom")).toBeNull();
  graph.dispose();
});

it("respects a short upward wheel gesture through stream updates and follows again on demand", async () => {
  const sessionId = "sess-solir-welcome";
  const graph = makeTimelineGraph(sessionId, makeSampleBlocks(sessionId), new Map());
  render(
    <StaveProvider graph={graph}>
      <ChatMainCanvas />
    </StaveProvider>
  );
  const viewport = screen.getByTestId("solir-conversation-scroll");
  Object.defineProperties(viewport, {
    scrollHeight: { value: 1600, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  viewport.scrollTop = 1000;
  fireEvent.scroll(viewport);
  fireEvent.wheel(viewport, { deltaY: -12 });
  viewport.scrollTop = 988;
  fireEvent.scroll(viewport);
  await act(async () => {
    viewport.firstElementChild?.append("streamed text");
  });
  expect(viewport.scrollTop).toBe(988);
  fireEvent.click(screen.getByTestId("solir-jump-to-bottom"));
  expect(viewport.scrollTop).toBe(1000);
  expect(screen.queryByTestId("solir-jump-to-bottom")).toBeNull();
  graph.dispose();
});

it("hides the jump-to-bottom button when the user manually scrolls back to the end", () => {
  const sessionId = "sess-solir-welcome";
  const graph = makeTimelineGraph(sessionId, makeSampleBlocks(sessionId));
  render(
    <StaveProvider graph={graph}>
      <ChatMainCanvas />
    </StaveProvider>
  );
  const viewport = screen.getByTestId("solir-conversation-scroll");
  Object.defineProperties(viewport, {
    scrollHeight: { value: 1600, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  const bottom = viewport.scrollHeight - viewport.clientHeight;
  viewport.scrollTop = bottom;
  fireEvent.scroll(viewport);
  viewport.scrollTop = 400;
  fireEvent.scroll(viewport);
  expect(screen.getByTestId("solir-jump-to-bottom")).toBeTruthy();

  viewport.scrollTop = bottom - 12;
  fireEvent.scroll(viewport);
  expect(screen.getByTestId("solir-jump-to-bottom")).toBeTruthy();

  viewport.scrollTop = bottom;
  fireEvent.scroll(viewport);
  expect(screen.queryByTestId("solir-jump-to-bottom")).toBeNull();

  graph.dispose();
});

it("follows a virtual row correction during output until the reader moves up", () => {
  const sid = "sess-solir-welcome";
  const graph = makeTimelineGraph(sid, makeSampleBlocks(sid));
  const body = (streaming: boolean) => (
    <StaveProvider graph={graph}>
      <AutoScrollViewport streaming={streaming}>
        <div />
      </AutoScrollViewport>
    </StaveProvider>
  );
  const view = render(body(true));
  const viewport = screen.getByTestId("solir-conversation-scroll");
  Object.defineProperties(viewport, {
    scrollHeight: { value: 1600, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  viewport.scrollTop = 1000;
  fireEvent.scroll(viewport);
  viewport.scrollTop = 900;
  fireEvent.scroll(viewport);
  expect(viewport.scrollTop).toBe(1000);
  fireEvent.wheel(viewport, { deltaY: -12 });
  viewport.scrollTop = 988;
  fireEvent.scroll(viewport);
  view.rerender(body(false));
  expect(viewport.scrollTop).toBe(988);
  graph.dispose();
});
