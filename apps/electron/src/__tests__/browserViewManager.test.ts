import { describe, expect, it } from "vitest";
import type { BrowserBounds, BrowserViewEvent } from "../shared/bridgeContract";
import {
  evaluateNavigationPolicy,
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

interface FakeGuestRecord {
  readonly partition: string;
  readonly events: BrowserGuestEvents;
  loadedUrls: string[];
  attached: boolean;
  bounds: BrowserBounds | null;
  destroyed: boolean;
  clearedStorage: boolean;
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
        setBounds(bounds: BrowserBounds) {
          rec.bounds = bounds;
        },
        attach() {
          rec.attached = true;
        },
        detach() {
          rec.attached = false;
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
});
