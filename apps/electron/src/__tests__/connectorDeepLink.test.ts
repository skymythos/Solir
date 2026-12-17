import { describe, expect, it } from "vitest";
import {
  createConnectorDeepLinkDispatcher,
  findConnectorDeepLinkInArgv,
  parseConnectorDeepLink,
} from "../main/connectorDeepLink";
import type { HostSurfaceEvent } from "../shared/bridgeContract";

describe("connectorDeepLink", () => {
  it("parses pair and pack-config intents cleanly", () => {
    const pair = parseConnectorDeepLink(
      "skymythos-connector://pair?endpoint=https%3A%2F%2Fharness.example.com%2F&code=lc-1234&label=Staging"
    );
    expect(pair).toEqual({
      kind: "pair",
      rawUrl:
        "skymythos-connector://pair?endpoint=https%3A%2F%2Fharness.example.com%2F&code=lc-1234&label=Staging",
      endpointUrl: "https://harness.example.com",
      pairingCode: "lc-1234",
      label: "Staging",
    });

    const pack = parseConnectorDeepLink(
      "skymythos-connector://pack-config?server=https://cloud.skymythos.ai&workspace=ws-prod"
    );
    expect(pack).toEqual({
      kind: "pack-config",
      rawUrl:
        "skymythos-connector://pack-config?server=https://cloud.skymythos.ai&workspace=ws-prod",
      serverUrl: "https://cloud.skymythos.ai",
      workspaceId: "ws-prod",
    });
  });

  it("rejects unknown schemes and non-http endpoint values", () => {
    expect(parseConnectorDeepLink("https://harness.example.com/pair")).toBeNull();
    expect(parseConnectorDeepLink("skymythos-connector://unknown?x=1")).toBeNull();

    const javascriptEndpoint = parseConnectorDeepLink(
      "skymythos-connector://pair?endpoint=javascript:alert(1)&code=abc"
    );
    expect(javascriptEndpoint?.kind).toBe("pair");
    if (javascriptEndpoint?.kind === "pair") {
      expect(javascriptEndpoint.endpointUrl).toBe("");
    }
  });

  it("extracts deep links from argv and buffers dispatch until window finishes loading", () => {
    const deepUrl = "skymythos-connector://pack-config?server=https://harness.local&workspace=ws-1";
    expect(findConnectorDeepLinkInArgv(["Solir", "--flag", deepUrl])).toBe(deepUrl);
    expect(findConnectorDeepLinkInArgv(["Solir", "--flag"])).toBeNull();

    const sent: HostSurfaceEvent[] = [];
    let loaded = false;
    let winOpenCount = 0;
    const fakeWin = { id: 1 };
    let activeWin: typeof fakeWin | null = null;
    const dispatcher = createConnectorDeepLinkDispatcher({
      getMainWindow: () => activeWin,
      openWindow: () => {
        winOpenCount += 1;
        activeWin = fakeWin;
      },
      isWindowLoaded: () => loaded,
      focusWindow: () => {},
      sendEvent: (_w, ev) => sent.push(ev),
    });

    dispatcher.dispatchUrl(deepUrl);
    expect(winOpenCount).toBe(1);
    expect(sent).toHaveLength(0);

    loaded = true;
    dispatcher.flushLoadedWindow(fakeWin);
    expect(sent).toEqual([{ type: "connectorDeepLink", url: deepUrl }]);
  });
});
