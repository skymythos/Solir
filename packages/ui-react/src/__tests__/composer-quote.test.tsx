import { describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ComposerDock } from "../components/ComposerDock";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";
import { buildQuoteExcerpt, splitLeadingQuote } from "../lib/quoteFormatting";

function makeTestCapabilities(): Capabilities {
  return {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
}

function makeTestNative(): NativeModules {
  return {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString() {}, remove() {} },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link: { send: async () => {}, onFrame: () => () => {} },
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
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };
}

describe("quoteFormatting & Quote UI", () => {
  it("formats excerpts and splits leading blockquote cleanly", () => {
    expect(buildQuoteExcerpt("  a\n\n\n\nb  ", 50)).toBe("a\n\nb");
    expect(buildQuoteExcerpt("abcdef", 4)).toBe("abcd…");
    expect(splitLeadingQuote("> one\n> two\n\nfollow up")).toEqual({
      quoteLines: ["one", "two"],
      body: "follow up",
    });
    expect(splitLeadingQuote("> only quote")).toEqual({
      quoteLines: [],
      body: "> only quote",
    });
  });

  it("quotes assistant message into ComposerQuoteBar, focuses composer, and clears", async () => {
    const graph = createObjectGraph({
      native: makeTestNative(),
      capabilities: makeTestCapabilities(),
      seedBlocks: {
        "sess-solir-welcome": [
          {
            id: "a-quote-1",
            sessionId: "sess-solir-welcome",
            role: "assistant",
            kind: "text",
            cli: "claude",
            content: "LoopForge uses domain-scoped repos.",
            createdAt: "2026-12-12T00:00:00Z",
          },
          {
            id: "u-quote-1",
            sessionId: "sess-solir-welcome",
            role: "user",
            kind: "text",
            content: "> LoopForge uses domain-scoped repos.\n\nShow RunsRepo details",
            createdAt: "2026-12-12T00:00:01Z",
          },
        ],
      },
    });

    const view = render(
      <StaveProvider graph={graph}>
        <div>
          <StreamBlockRow blockId="a-quote-1" />
          <StreamBlockRow blockId="u-quote-1" />
          <ComposerDock />
        </div>
      </StaveProvider>
    );

    const quoteButtons = view.getAllByRole("button", { name: "Quote" });
    const firstQuoteBtn = quoteButtons[0];
    expect(quoteButtons).toHaveLength(2);
    for (const button of quoteButtons) {
      expect(button.getAttribute("aria-label")).toBe("Quote");
      expect(button.title).toBe("");
      expect(button.querySelector("svg.lucide-quote")).toBeTruthy();
      expect(button.textContent).toBe("");
    }
    expect(firstQuoteBtn).toBeDefined();
    if (firstQuoteBtn) {
      fireEvent.focus(firstQuoteBtn);
      expect((await view.findByRole("tooltip")).textContent).toBe("Quote");
      fireEvent.blur(firstQuoteBtn);
      fireEvent.click(firstQuoteBtn);
    }

    await waitFor(() => {
      expect(view.getByTestId("solir-composer-quote-bar").textContent).toContain(
        "LoopForge uses domain-scoped repos."
      );
    });
    expect(document.activeElement?.id).toBe("solir-composer-input");

    const quotedBlockquote = view.container.querySelector("blockquote");
    expect(quotedBlockquote?.textContent).toContain("LoopForge uses domain-scoped repos.");
    expect(view.container.textContent).toContain("Show RunsRepo details");

    fireEvent.click(view.getByRole("button", { name: "Remove quote" }));
    await waitFor(() => {
      expect(view.queryByTestId("solir-composer-quote-bar")).toBeNull();
    });

    cleanup();
    graph.dispose();
  });
});

it("counts complete graphemes when truncating a quote", () => {
  for (const cluster of [
    "\u{1f642}",
    "e\u0301",
    "\u{1f469}\u200d\u{1f4bb}",
    "\u{1f1fa}\u{1f1f8}",
  ]) {
    expect(buildQuoteExcerpt("A" + cluster + "B", 2)).toBe("A" + cluster + "\u2026");
    expect(buildQuoteExcerpt("A" + cluster, 2)).toBe("A" + cluster);
  }
});
