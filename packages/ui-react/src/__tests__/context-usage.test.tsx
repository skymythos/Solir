import { describe, expect, it } from "vite-plus/test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { ContextUsageBadge } from "../components/ContextUsageBadge";

function makeGraph() {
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
  return createObjectGraph({ native, capabilities });
}

describe("ContextUsageBadge", () => {
  it("renders circular ring and opens popover with per-CLI context window details", async () => {
    const graph = makeGraph();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "codex" });
      await graph.dispatcher.dispatch({ kind: "composer.addAttachment", path: "/tmp/a.ts" });
      await graph.dispatcher.dispatch({ kind: "composer.addAttachment", path: "/tmp/b.ts" });
    });

    const { container } = render(
      <StaveProvider graph={graph}>
        <ContextUsageBadge />
      </StaveProvider>
    );

    const btn = container.querySelector('button[data-context-usage="codex"]');
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain("1%");
    expect(btn?.getAttribute("title")).toContain("400k");

    if (btn) {
      fireEvent.click(btn);
    }
    expect(document.body.textContent).toContain("2k / 400k");
    expect(document.body.textContent).toContain("Estimated");

    cleanup();
    graph.dispose();
  });
});
