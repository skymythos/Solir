import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import type {
  BrowserAnnotationPin,
  BrowserBounds,
  BrowserViewEvent,
} from "../shared/bridgeContract";
import { parseAnnotationConsoleMessage } from "../main/browserAnnotationOverlay";
import {
  AGENT_CURSOR_OVERLAY_ID,
  buildHideAgentCursorOverlayScript,
  buildShowAgentCursorOverlayScript,
} from "../main/browserAgentOverlay";
import { parseBrowserRequest } from "../main/browserIpcParser";
import {
  evaluateNavigationPolicy,
  isRestrictedAgentHost,
  MAX_LIVE_BROWSER_VIEWS,
  USER_BROWSER_PARTITION,
} from "../main/browserPolicy";
import {
  BrowserViewManager,
  resolveClampedBrowserBounds,
  type BrowserGuestEvents,
  type BrowserGuestFactory,
  type BrowserGuestHandle,
} from "../main/browserViewManager";
import type { BrowserCookieService } from "../main/chromeCookieImporter";
import {
  decryptChromeMacCookie,
  deriveChromeMacKey,
  matchesDomainFilter,
  parsePortableCookies,
} from "../main/chromeCookieParser";

interface FakeGuestRecord {
  readonly partition: string;
  readonly events: BrowserGuestEvents;
  loadedUrls: string[];
  attached: boolean;
  bounds: BrowserBounds | null;
  destroyed: boolean;
  clearedStorage: boolean;
  annotationMode: boolean;
  syncedPins: readonly BrowserAnnotationPin[];
  canGoBackFlag: boolean;
  canGoForwardFlag: boolean;
  devToolsOpened: boolean;
  devToolsToggleCount: number;
  overlayStatuses: string[];
  overlayHideCount: number;
}

function createFakeFactory(): {
  readonly factory: BrowserGuestFactory;
  readonly created: FakeGuestRecord[];
} {
  const created: FakeGuestRecord[] = [];
  const factory: BrowserGuestFactory = {
    createGuest(partition: string, events: BrowserGuestEvents): BrowserGuestHandle {
      const rec: FakeGuestRecord = {
        partition,
        events,
        loadedUrls: [],
        attached: false,
        bounds: null,
        destroyed: false,
        clearedStorage: false,
        annotationMode: false,
        syncedPins: [],
        canGoBackFlag: false,
        canGoForwardFlag: false,
        devToolsOpened: false,
        devToolsToggleCount: 0,
        overlayStatuses: [],
        overlayHideCount: 0,
      };
      created.push(rec);
      return {
        partition,
        loadURL(url: string) {
          rec.loadedUrls.push(url);
        },
        goBack() {},
        goForward() {},
        reload() {},
        canGoBack() {
          return rec.canGoBackFlag;
        },
        canGoForward() {
          return rec.canGoForwardFlag;
        },
        setBounds(bounds: BrowserBounds) {
          rec.bounds = bounds;
        },
        attach() {
          rec.attached = true;
        },
        detach() {
          rec.attached = false;
        },
        async captureSnapshot() {
          return "data:image/png;base64,MOCKSNAP";
        },
        async setAnnotationMode(enabled: boolean) {
          rec.annotationMode = enabled;
        },
        async syncAnnotationPins(pins: readonly BrowserAnnotationPin[]) {
          rec.syncedPins = pins;
        },
        toggleDevTools() {
          rec.devToolsToggleCount += 1;
          rec.devToolsOpened = !rec.devToolsOpened;
        },
        closeDevTools() {
          rec.devToolsOpened = false;
        },
        async showAgentCursorOverlay(statusText: string) {
          rec.overlayStatuses.push(statusText);
        },
        async hideAgentCursorOverlay() {
          rec.overlayHideCount += 1;
        },
        async destroy(clearStorage: boolean) {
          rec.attached = false;
          rec.destroyed = true;
          rec.clearedStorage = clearStorage;
        },
      };
    },
  };
  return { factory, created };
}

describe("BrowserViewManager lazy budget, partitions, modal hide, and agent guardrails", () => {
  it("creates zero guests at startup and isolates user vs preview partitions", async () => {
    const { factory, created } = createFakeFactory();
    const events: BrowserViewEvent[] = [];
    const manager = new BrowserViewManager(factory, (ev) => events.push(ev));

    expect(manager.liveGuestCount).toBe(0);
    expect(created).toHaveLength(0);

    await manager.handleRequest({
      op: "openTab",
      tabId: "user-1",
      url: "https://example.com",
      mode: "user",
      bounds: { x: 10, y: 20, width: 800, height: 600 },
    });
    await manager.handleRequest({
      op: "openTab",
      tabId: "prev-1",
      url: "http://127.0.0.1:5173",
      mode: "preview",
      bounds: { x: 10, y: 20, width: 800, height: 600 },
    });

    expect(created).toHaveLength(2);
    expect(created[0]?.partition).toBe(USER_BROWSER_PARTITION);
    expect(created[1]?.partition).toBe("solir-preview-prev-1");
    expect(created[1]?.partition.startsWith("persist:")).toBe(false);

    await manager.handleRequest({ op: "closeTab", tabId: "prev-1" });
    expect(created[1]?.destroyed).toBe(true);
    expect(created[1]?.clearedStorage).toBe(true);

    await manager.handleRequest({ op: "closeTab", tabId: "user-1" });
    expect(created[0]?.clearedStorage).toBe(false);
  });

  it("enforces max 10 live views via LRU suspension and cold URL restore", async () => {
    const { factory, created } = createFakeFactory();
    const events: BrowserViewEvent[] = [];
    const manager = new BrowserViewManager(
      factory,
      (ev) => events.push(ev),
      MAX_LIVE_BROWSER_VIEWS
    );

    for (let i = 1; i <= 11; i += 1) {
      await manager.handleRequest({
        op: "openTab",
        tabId: `tab-${i}`,
        url: `https://site-${i}.example.com`,
        mode: "user",
        bounds: { x: 0, y: 0, width: 640, height: 480 },
      });
    }

    expect(manager.liveGuestCount).toBe(10);
    const suspendedEvents = events.filter((ev) => ev.type === "suspended");
    expect(suspendedEvents).toHaveLength(1);
    expect(suspendedEvents[0]?.tabId).toBe("tab-1");
    expect(created[0]?.destroyed).toBe(true);

    await manager.handleRequest({ op: "activateTab", tabId: "tab-1" });
    expect(manager.liveGuestCount).toBe(10);
    const restoredEvents = events.filter((ev) => ev.type === "restored");
    expect(restoredEvents).toHaveLength(1);
    expect(restoredEvents[0]?.tabId).toBe("tab-1");
    expect(created[created.length - 1]?.loadedUrls).toContain("https://site-1.example.com/");
  });

  it("hides active view when WebView modal opens and restores on close", async () => {
    const { factory, created } = createFakeFactory();
    const manager = new BrowserViewManager(factory, () => {});
    const bounds: BrowserBounds = { x: 260, y: 60, width: 900, height: 700 };

    await manager.handleRequest({
      op: "openTab",
      tabId: "t1",
      url: "https://docs.example.com",
      mode: "user",
      bounds,
    });
    expect(created[0]?.attached).toBe(true);
    expect(created[0]?.bounds).toEqual(bounds);

    await manager.handleRequest({ op: "setModalVisible", visible: true });
    expect(created[0]?.attached).toBe(false);

    await manager.handleRequest({ op: "setModalVisible", visible: false });
    expect(created[0]?.attached).toBe(true);
    expect(created[0]?.bounds).toEqual(bounds);
  });

  it("blocks unauthorized loopback, link-local, and file:// URLs for agent actions", async () => {
    const blockedUrls = [
      "file:///etc/passwd",
      "http://127.0.0.1:8080/admin",
      "http://127.255.0.1/",
      "http://localhost:3000/",
      "http://sub.localhost:3000/",
      "http://0.0.0.0:9000/",
      "http://[::1]:8080/",
      "http://[::]:8080/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::ffff:127.0.0.1]:8080/",
      "javascript:alert(1)",
    ];
    for (const url of blockedUrls) {
      const verdict = evaluateNavigationPolicy(url, "agent");
      expect(verdict.allowed).toBe(false);
    }

    expect(evaluateNavigationPolicy("https://docs.solir.ai/guide", "agent").allowed).toBe(true);
    expect(evaluateNavigationPolicy("http://127.0.0.1:5173", "agent", ["127.0.0.1"]).allowed).toBe(
      true
    );
    expect(evaluateNavigationPolicy("file:///tmp/x", "agent", ["localhost"]).allowed).toBe(false);

    const { factory, created } = createFakeFactory();
    const events: BrowserViewEvent[] = [];
    const manager = new BrowserViewManager(factory, (ev) => events.push(ev));

    await manager.handleRequest({
      op: "openTab",
      tabId: "agent-tab",
      url: "https://example.com",
      mode: "user",
    });
    await manager.handleRequest({ op: "setAgentActive", tabId: "agent-tab", active: true });

    const navRes = await manager.handleRequest({
      op: "navigate",
      tabId: "agent-tab",
      url: "http://127.0.0.1:9222/json",
      actor: "agent",
    });
    expect(navRes.ok).toBe(false);

    let prevented = false;
    created[0]?.events.onWillNavigate("file:///etc/hosts", () => {
      prevented = true;
    });
    expect(prevented).toBe(true);
    expect(events.some((ev) => ev.type === "blocked")).toBe(true);
  });

  it("translates and strictly clamps WebContentsView bounds inside native detailBounds", async () => {
    const detail = { x: 266, y: 52, width: 828, height: 800 };
    expect(resolveClampedBrowserBounds({ x: 400, y: 20, width: 420, height: 760 }, detail)).toEqual(
      {
        x: 666,
        y: 72,
        width: 420,
        height: 760,
      }
    );
    expect(
      resolveClampedBrowserBounds({ x: -100, y: -30, width: 1200, height: 950 }, detail)
    ).toEqual({
      x: 266,
      y: 52,
      width: 828,
      height: 800,
    });
    expect(resolveClampedBrowserBounds({ x: 900, y: 20, width: 200, height: 300 }, detail)).toEqual(
      {
        x: 1094,
        y: 72,
        width: 0,
        height: 300,
      }
    );

    const { factory, created } = createFakeFactory();
    const manager = new BrowserViewManager(factory, () => {});
    manager.setDetailBounds(detail);

    await manager.handleRequest({
      op: "openTab",
      tabId: "detail-clamped",
      url: "https://example.com",
      mode: "user",
      bounds: { x: 300, y: 10, width: 600, height: 900 },
    });

    expect(created[0]?.attached).toBe(true);
    expect(created[0]?.bounds).toEqual({
      x: 566,
      y: 62,
      width: 528,
      height: 790,
    });

    manager.setDetailBounds({ x: 0, y: 52, width: 1100, height: 800 });
    expect(created[0]?.bounds).toEqual({
      x: 300,
      y: 62,
      width: 600,
      height: 790,
    });

    manager.setDetailBounds({ x: 266, y: 52, width: 200, height: 800 });
    expect(created[0]?.attached).toBe(false);
  });

  it("handles Chrome cookie import ops, portable cookie parsing, and AES-128-CBC v10 host-hash decryption", async () => {
    const key = deriveChromeMacKey("mock-chrome-secret");
    const iv = Buffer.alloc(16, 0x20);
    const hostKey = ".github.com";
    const hostHash = crypto.createHash("sha256").update(hostKey).digest();
    const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
    const encrypted = Buffer.concat([
      Buffer.from("v10", "ascii"),
      cipher.update(Buffer.concat([hostHash, Buffer.from("sess_token_42", "utf8")])),
      cipher.final(),
    ]);
    expect(decryptChromeMacCookie(encrypted.toString("hex"), hostKey, key)).toBe("sess_token_42");
    expect(matchesDomainFilter(".api.github.com", "github.com")).toBe(true);
    expect(matchesDomainFilter(".example.org", "github.com")).toBe(false);

    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const jsonParsed = parsePortableCookies(
      JSON.stringify([
        {
          domain: ".x.com",
          name: "auth_token",
          value: "abc",
          secure: true,
          expirationDate: futureExp,
        },
      ])
    );
    expect(jsonParsed).toHaveLength(1);
    expect(jsonParsed[0]?.url).toBe("https://x.com/");

    const netscapeParsed = parsePortableCookies(
      `#HttpOnly_.github.com\tTRUE\t/\tTRUE\t${futureExp}\tuser_session\txyz\n`
    );
    expect(netscapeParsed).toHaveLength(1);
    expect(netscapeParsed[0]?.httpOnly).toBe(true);

    const clearedCalls: number[] = [];
    const cookieService: BrowserCookieService = {
      async listChromeProfiles() {
        return [{ id: "Default", name: "Work", email: "dev@solir.ai" }];
      },
      async importChromeCookies() {
        return { importedCount: 12, skippedCount: 2, domainsCount: 3 };
      },
      async importJsonCookies() {
        return { importedCount: 4, skippedCount: 0, domainsCount: 1 };
      },
      async clearCookies() {
        clearedCalls.push(1);
      },
    };
    const { factory } = createFakeFactory();
    const manager = new BrowserViewManager(
      factory,
      () => {},
      MAX_LIVE_BROWSER_VIEWS,
      cookieService
    );

    const listRes = await manager.handleRequest({ op: "listChromeProfiles" });
    expect(listRes.ok).toBe(true);
    expect(listRes.profiles).toHaveLength(1);

    const importRes = await manager.handleRequest({
      op: "importChromeCookies",
      profileId: "Default",
      domainFilter: "github.com",
    });
    expect(importRes.cookieImport).toEqual({ importedCount: 12, skippedCount: 2, domainsCount: 3 });

    await manager.handleRequest({ op: "clearCookies" });
    expect(clearedCalls).toHaveLength(1);
  });

  it("authenticates annotation console picks by nonce and syncs pins to active guest", async () => {
    const nonce = "__SOLIR_ANN_testnonce__";
    expect(parseAnnotationConsoleMessage('forged{"selector":"#x"}', nonce)).toBeNull();
    const valid = parseAnnotationConsoleMessage(
      `${nonce}${JSON.stringify({
        url: "https://example.com",
        selector: "#hero > h1",
        tagName: "H1",
        textExcerpt: "Welcome",
        rect: { x: 10, y: 20, width: 200, height: 40 },
      })}`,
      nonce
    );
    expect(valid?.selector).toBe("#hero > h1");
    expect(valid?.tagName).toBe("h1");

    const { factory, created } = createFakeFactory();
    const events: BrowserViewEvent[] = [];
    const manager = new BrowserViewManager(factory, (ev) => events.push(ev));

    await manager.handleRequest({
      op: "openTab",
      tabId: "ann-tab",
      url: "https://example.com",
      mode: "user",
    });
    await manager.handleRequest({ op: "setAnnotationMode", tabId: "ann-tab", enabled: true });
    expect(created[0]?.annotationMode).toBe(true);

    await manager.handleRequest({
      op: "syncAnnotationPins",
      tabId: "ann-tab",
      pins: [{ id: "ann-1", index: 1, selector: "#hero > h1", comment: "Tighten margin" }],
    });
    expect(created[0]?.syncedPins).toHaveLength(1);

    created[0]?.events.onAnnotationPicked?.({
      url: "https://example.com",
      selector: "#hero > h1",
      tagName: "h1",
      textExcerpt: "Welcome",
      rect: { x: 10, y: 20, width: 200, height: 40 },
      thumbnailDataUrl: "data:image/png;base64,AAA",
    });
    expect(
      events.some((ev) => ev.type === "annotationPicked" && ev.selector === "#hero > h1")
    ).toBe(true);
  });

  it("captures and clears page snapshot around modal detach/re-attach", async () => {
    const { factory, created } = createFakeFactory();
    const events: BrowserViewEvent[] = [];
    const manager = new BrowserViewManager(factory, (ev) => events.push(ev));

    await manager.handleRequest({
      op: "openTab",
      tabId: "snap-tab",
      url: "https://example.com",
      mode: "user",
      bounds: { x: 400, y: 80, width: 600, height: 700 },
    });
    expect(created[0]?.attached).toBe(true);

    await manager.handleRequest({ op: "setModalVisible", visible: true });
    expect(created[0]?.attached).toBe(false);
    expect(events).toContainEqual({
      type: "snapshot",
      tabId: "snap-tab",
      dataUrl: "data:image/png;base64,MOCKSNAP",
    });

    await manager.handleRequest({ op: "setModalVisible", visible: false });
    expect(created[0]?.attached).toBe(true);
    expect(events).toContainEqual({
      type: "snapshot",
      tabId: "snap-tab",
      dataUrl: null,
    });
  });

  it("blocks RFC1918, CGNAT, link-local, IPv6 ULA, internal hostnames, and IPv4-mapped IPv6 for agent SSRF protection", () => {
    const restrictedHosts = [
      "10.0.0.1",
      "10.255.255.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.0.1",
      "192.168.1.42",
      "100.64.0.1",
      "100.127.255.254",
      "169.254.169.254",
      "127.0.0.1",
      "127.0.1.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "0:0:0:0:0:0:0:1",
      "fe80::1",
      "fe80::1%en0",
      "febf::1234",
      "fc00::1",
      "fd12:3456:789a::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "::ffff:a00:1",
      "::ffff:172.16.0.1",
      "::ffff:ac10:1",
      "::ffff:192.168.1.1",
      "::ffff:c0a8:101",
      "::ffff:100.64.0.1",
      "::ffff:6440:1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:10.0.0.1",
      "localhost",
      "localhost.",
      "app.localhost",
      "printer.local",
      "db.internal",
      "metadata",
      "metadata.google.internal",
      "metadata.google.internal.",
      "ip6-localhost",
      "ip6-loopback",
    ];
    for (const host of restrictedHosts) {
      expect(isRestrictedAgentHost(host), `expected restricted host: ${host}`).toBe(true);
    }

    const restrictedUrls = [
      "http://10.0.0.5:8080/",
      "http://172.16.5.4/",
      "http://192.168.1.1/",
      "http://100.64.10.20/",
      "http://[fe80::1]/",
      "http://[fc00::1]/",
      "http://[fd00::1]/",
      "http://[::ffff:10.0.0.1]/",
      "http://[::ffff:192.168.1.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://service.internal/",
      "http://nas.local/",
      "http://ip6-localhost:3000/",
    ];
    for (const url of restrictedUrls) {
      expect(evaluateNavigationPolicy(url, "agent").allowed, `expected blocked URL: ${url}`).toBe(
        false
      );
    }

    const publicHosts = [
      "example.com",
      "8.8.8.8",
      "1.1.1.1",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.167.1.1",
      "192.169.1.1",
      "2001:4860:4860::8888",
      "::ffff:8.8.8.8",
    ];
    for (const host of publicHosts) {
      expect(isRestrictedAgentHost(host), `expected public host: ${host}`).toBe(false);
    }
  });

  it("enforces actor policy on openTab, merges allowedHosts on reopen, and preserves real navigation history on loading changes", async () => {
    const { factory, created } = createFakeFactory();
    const events: BrowserViewEvent[] = [];
    const manager = new BrowserViewManager(factory, (ev) => events.push(ev));

    const blockedOpen = await manager.handleRequest({
      op: "openTab",
      tabId: "agent-open",
      url: "http://10.0.0.2/secret",
      mode: "user",
      actor: "agent",
    });
    expect(blockedOpen.ok).toBe(false);
    expect(events.some((ev) => ev.type === "blocked" && ev.actor === "agent")).toBe(true);

    const allowedOpen = await manager.handleRequest({
      op: "openTab",
      tabId: "merged-tab",
      url: "http://127.0.0.1:3000",
      mode: "user",
      actor: "agent",
      allowedHosts: ["127.0.0.1"],
    });
    expect(allowedOpen.ok).toBe(true);
    expect(created[0]?.overlayStatuses).toContain("Agent navigating");

    const reopenRes = await manager.handleRequest({
      op: "openTab",
      tabId: "merged-tab",
      url: "http://localhost:5173",
      mode: "user",
      actor: "agent",
      allowedHosts: ["localhost"],
    });
    expect(reopenRes.ok).toBe(true);

    const navOldHost = await manager.handleRequest({
      op: "navigate",
      tabId: "merged-tab",
      url: "http://127.0.0.1:3000/page2",
      actor: "agent",
    });
    expect(navOldHost.ok).toBe(true);

    const guest = created[0];
    expect(guest).toBeDefined();
    if (!guest) return;
    guest.canGoBackFlag = true;
    guest.canGoForwardFlag = false;
    guest.events.onLoadingChanged(true);
    expect(events[events.length - 1]).toEqual({
      type: "navigation",
      tabId: "merged-tab",
      url: "http://127.0.0.1:3000/page2",
      canGoBack: true,
      canGoForward: false,
      isLoading: true,
    });

    guest.events.onLoadingChanged(false, true, true);
    expect(events[events.length - 1]).toEqual({
      type: "navigation",
      tabId: "merged-tab",
      url: "http://127.0.0.1:3000/page2",
      canGoBack: true,
      canGoForward: true,
      isLoading: false,
    });
  });

  it("restricts toggleDevTools to non-agent user partition tabs", async () => {
    const { factory, created } = createFakeFactory();
    const manager = new BrowserViewManager(factory, () => {});

    await manager.handleRequest({
      op: "openTab",
      tabId: "u1",
      url: "https://example.com",
      mode: "user",
    });
    await manager.handleRequest({
      op: "openTab",
      tabId: "p1",
      url: "http://127.0.0.1:5173",
      mode: "preview",
    });
    const userGuest = created[0];
    const previewGuest = created[1];
    if (!userGuest || !previewGuest) throw new Error("expected fake guests");

    expect(manager.toggleDevTools("u1")).toEqual({ ok: true });
    expect(userGuest.devToolsOpened).toBe(true);
    expect(userGuest.devToolsToggleCount).toBe(1);

    const viaIpc = await manager.handleRequest(
      parseBrowserRequest({ op: "toggleDevTools", tabId: "u1" })
    );
    expect(viaIpc.ok).toBe(true);
    expect(userGuest.devToolsOpened).toBe(false);

    expect(manager.toggleDevTools("p1").ok).toBe(false);
    expect(previewGuest.devToolsToggleCount).toBe(0);

    expect(manager.toggleDevTools("u1")).toEqual({ ok: true });
    expect(userGuest.devToolsOpened).toBe(true);

    await manager.handleRequest({ op: "setAgentActive", tabId: "u1", active: true });
    expect(userGuest.devToolsOpened).toBe(false);
    expect(manager.toggleDevTools("u1").ok).toBe(false);

    await manager.handleRequest({ op: "setAgentActive", tabId: "u1", active: false });
    expect(manager.toggleDevTools("u1")).toEqual({ ok: true });
  });

  it("injects and removes Shadow DOM agent cursor overlay for embedded views", async () => {
    const { factory, created } = createFakeFactory();
    const manager = new BrowserViewManager(factory, () => {});

    await manager.handleRequest({
      op: "openTab",
      tabId: "u1",
      url: "https://example.com",
      mode: "user",
    });
    const userGuest = created[0];
    if (!userGuest) throw new Error("expected fake guest");

    await manager.handleRequest({ op: "setAgentActive", tabId: "u1", active: true });
    expect(userGuest.overlayStatuses).toContain("Agent active");

    const showRes = await manager.showAgentCursorOverlay("u1", "Clicking Submit");
    expect(showRes.ok).toBe(true);
    expect(userGuest.overlayStatuses).toContain("Clicking Submit");

    const hideRes = await manager.hideAgentCursorOverlay("u1");
    expect(hideRes.ok).toBe(true);
    expect(userGuest.overlayHideCount).toBe(1);

    await manager.handleRequest({ op: "setAgentActive", tabId: "u1", active: false });
    expect(userGuest.overlayHideCount).toBe(2);

    const showScript = buildShowAgentCursorOverlayScript('Reading "Docs"');
    expect(showScript).toContain(AGENT_CURSOR_OVERLAY_ID);
    expect(showScript).toContain("attachShadow");
    expect(showScript).toContain('Reading \\"Docs\\"');
    expect(buildHideAgentCursorOverlayScript()).toContain(AGENT_CURSOR_OVERLAY_ID);
  });
});
