import { expect, it } from "vite-plus/test";
import { createObjectGraph } from "@solir/stave";
import { createDevNativeModules } from "./devNativeModules";
import { createWebViewDomHelpers } from "./webviewDomHelpers";

it("completes preview replay before accepting main and side chat replies", async () => {
  const graph = createObjectGraph({
    native: createDevNativeModules({
      ...createWebViewDomHelpers(),
      storage: { getString: () => null, setString() {}, remove() {} },
    }),
    capabilities: {
      supportsNativeLiquidGlass: false,
      supportsLocalPty: false,
      supportsFilePicker: false,
      supportsP2PDirect: false,
      supportsSystemKeychain: false,
      prefersReducedTransparency: false,
      prefersReducedMotion: false,
      viewportClass: "wide",
    },
  });
  const dispatch = graph.dispatcher.dispatch;
  await dispatch({ kind: "session.bootstrap" });
  expect(graph.getState().activeSessionId).toBe("");
  expect(graph.getState().replayPendingByTopic).toEqual({});
  await dispatch({
    kind: "chat.send",
    sessionId: "",
    prompt: "hello",
    cli: "claude",
    idempotencyKey: "main",
  });
  const main = graph.getState().activeSessionId;
  expect(main).not.toBe("");
  await dispatch({ kind: "composer.seedDraft", text: "main draft" });
  await dispatch({ kind: "ui.toggleSideChat", quote: "reference" });
  expect(graph.getState().composerQuote).toBeNull();
  expect(graph.getState().sideChatDraft).toBe("> reference\n\n");
  const prompt = graph.getState().sideChatDraft + "review";
  await dispatch({
    kind: "composer.edit",
    sideChat: true,
    viewKey: graph.getState().sessionViewKey,
    text: prompt,
  });
  await dispatch({ kind: "sidechat.send", prompt, idempotencyKey: "review" });
  expect(graph.getState().sideChatDraft).toBe("");
  expect(graph.getState().composerDraft).toBe("main draft");
  const side = graph.getState().workspaceTabs.find((t) => t.kind === "sidechat")?.targetId;
  if (!side) throw new Error("Missing preview side chat");
  const state = graph.getState();
  expect(state.isStreaming).toBe(false);
  expect(state.replayPendingByTopic).toEqual({});
  expect(state.activeSessionId).toBe(main);
  expect(state.unreadBySession[side]).toBeUndefined();
  for (const [id, text] of [
    [main, "hello"],
    [side, "review"],
  ] as const) {
    const ids = state.blockIdsBySession[id];
    expect(ids).toHaveLength(2);
    expect(state.blocksById[ids?.[1] ?? ""]?.content).toContain(text);
  }
  graph.dispose();
});
