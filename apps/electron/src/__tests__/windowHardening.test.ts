import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SOLIR_IPC_CHANNELS } from "../shared/bridgeContract";
import {
  buildDetachedWindowOptions,
  DetachedWindowManager,
  type DetachedHostWindow,
} from "../main/detachedWindowManager";
import { SolirdSidecar } from "../main/solirdSidecar";
import {
  attachWindowBoundsPersistence,
  clampBoundsToVisibleDisplays,
  loadPersistedWindowBounds,
  resolveInitialWindowBounds,
  savePersistedWindowBounds,
  WINDOW_BOUNDS_FILENAME,
  type DisplayWorkArea,
  type PersistableWindow,
  type WindowBoundsRect,
} from "../main/windowBoundsStore";
import {
  broadcastToWindows,
  collectLiveWindows,
  type BroadcastTargetWindow,
} from "../main/windowBroadcast";
import { buildMainWindowOptions } from "../main/windowManager";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-win-hardening-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface FakeBroadcastDetachedWindow extends DetachedHostWindow, BroadcastTargetWindow {
  destroyed: boolean;
  readonly sent: Array<{ readonly channel: string; readonly payload: unknown }>;
  emitClosed(): void;
}

function createFakeBroadcastWindow(): FakeBroadcastDetachedWindow {
  const closedListeners: Array<() => void> = [];
  const win: FakeBroadcastDetachedWindow = {
    destroyed: false,
    sent: [],
    isDestroyed() {
      return win.destroyed;
    },
    focus() {},
    show() {},
    close() {
      win.destroyed = true;
      win.emitClosed();
    },
    once(_event, listener) {
      closedListeners.push(listener);
    },
    emitClosed() {
      win.destroyed = true;
      const items = closedListeners.splice(0, closedListeners.length);
      for (const listener of items) listener();
    },
    webContents: {
      send(channel: string, payload: unknown) {
        win.sent.push({ channel, payload });
      },
    },
  };
  return win;
}

function createFakePersistableWindow(initial: WindowBoundsRect): {
  readonly win: PersistableWindow;
  setBounds(next: WindowBoundsRect): void;
  setMinimized(val: boolean): void;
  emit(ev: "move" | "resize" | "closed"): void;
} {
  let bounds = initial;
  let minimized = false;
  let destroyed = false;
  const listeners: Record<"move" | "resize" | "closed", Set<() => void>> = {
    move: new Set(),
    resize: new Set(),
    closed: new Set(),
  };

  const win: PersistableWindow = {
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    isMaximized: () => false,
    getBounds: () => bounds,
    on(event, listener) {
      listeners[event].add(listener);
    },
    off(event, listener) {
      listeners[event].delete(listener);
    },
  };

  return {
    win,
    setBounds(next) {
      bounds = next;
    },
    setMinimized(val) {
      minimized = val;
    },
    emit(ev) {
      if (ev === "closed") destroyed = true;
      for (const fn of Array.from(listeners[ev])) fn();
    },
  };
}

describe("Window bounds persistence, display clamping, and platform chrome guards", () => {
  it("persists bounds, clamps off-screen windows to active displays, and honors SOLIR_WINDOW_BOUNDS first", () => {
    const dir = createTempDir();
    const primary: DisplayWorkArea = { x: 0, y: 0, width: 1920, height: 1080 };
    const secondary: DisplayWorkArea = { x: 1920, y: 0, width: 2560, height: 1440 };

    savePersistedWindowBounds(dir, { x: 2100, y: 120, width: 1400, height: 900 });
    expect(fs.existsSync(path.join(dir, WINDOW_BOUNDS_FILENAME))).toBe(true);
    expect(loadPersistedWindowBounds(dir)).toEqual({ x: 2100, y: 120, width: 1400, height: 900 });

    expect(
      resolveInitialWindowBounds({
        userDataDir: dir,
        displays: [primary, secondary],
      })
    ).toEqual({ x: 2100, y: 120, width: 1400, height: 900 });

    const snappedToPrimary = resolveInitialWindowBounds({
      userDataDir: dir,
      displays: [primary],
    });
    expect(snappedToPrimary).toEqual({ x: 260, y: 90, width: 1400, height: 900 });

    const partialClamp = clampBoundsToVisibleDisplays(
      { x: 1500, y: 800, width: 1280, height: 820 },
      [primary]
    );
    expect(partialClamp).toEqual({ x: 640, y: 260, width: 1280, height: 820 });

    const envOverride = resolveInitialWindowBounds({
      envRaw: "-4000,-3000,1280,820",
      userDataDir: dir,
      displays: [primary],
    });
    expect(envOverride).toEqual({ x: -4000, y: -3000, width: 1280, height: 820 });
  });

  it("debounces move/resize persistence and skips saves while minimized", () => {
    vi.useFakeTimers();
    const dir = createTempDir();
    const fake = createFakePersistableWindow({ x: 100, y: 100, width: 1280, height: 820 });
    const dispose = attachWindowBoundsPersistence(fake.win, dir, 150);

    fake.setBounds({ x: 200, y: 180, width: 1300, height: 840 });
    fake.emit("move");
    vi.advanceTimersByTime(100);
    expect(loadPersistedWindowBounds(dir)).toBeNull();

    fake.setBounds({ x: 320, y: 210, width: 1440, height: 900 });
    fake.emit("resize");
    vi.advanceTimersByTime(150);
    expect(loadPersistedWindowBounds(dir)).toEqual({ x: 320, y: 210, width: 1440, height: 900 });

    fake.setMinimized(true);
    fake.setBounds({ x: -32000, y: -32000, width: 100, height: 100 });
    fake.emit("move");
    vi.advanceTimersByTime(200);
    expect(loadPersistedWindowBounds(dir)).toEqual({ x: 320, y: 210, width: 1440, height: 900 });

    dispose();
  });

  it("gates macOS glass and hiddenInset chrome strictly on darwin for main and detached windows", () => {
    const macMainGlass = buildMainWindowOptions({
      preloadPath: "/tmp/preload.cjs",
      useNativeGlass: true,
      platform: "darwin",
    });
    expect(macMainGlass.transparent).toBe(true);
    expect(macMainGlass.backgroundColor).toBe("#00000000");
    expect(macMainGlass.titleBarStyle).toBe("hiddenInset");
    expect(macMainGlass.trafficLightPosition).toEqual({ x: 24, y: 21 });
    expect(macMainGlass.vibrancy).toBeUndefined();

    const macMainVibrancy = buildMainWindowOptions({
      preloadPath: "/tmp/preload.cjs",
      useNativeGlass: false,
      platform: "darwin",
    });
    expect(macMainVibrancy.vibrancy).toBe("sidebar");
    expect(macMainVibrancy.titleBarStyle).toBe("hiddenInset");

    const linuxMain = buildMainWindowOptions({
      preloadPath: "/tmp/preload.cjs",
      useNativeGlass: true,
      platform: "linux",
    });
    expect(linuxMain.frame).toBe(true);
    expect(linuxMain.transparent).toBe(false);
    expect(linuxMain.titleBarStyle).toBeUndefined();
    expect(linuxMain.trafficLightPosition).toBeUndefined();
    expect(linuxMain.backgroundColor).toBeUndefined();

    const macDetached = buildDetachedWindowOptions("/tmp/preload.cjs", "Diff", false, "darwin");
    expect(macDetached.transparent).toBe(true);
    expect(macDetached.backgroundColor).toBe("#00000000");
    expect(macDetached.titleBarStyle).toBe("hiddenInset");
    expect(macDetached.trafficLightPosition).toBeDefined();
    expect(macDetached.vibrancy).toBe("sidebar");

    const winDetached = buildDetachedWindowOptions("/tmp/preload.cjs", "Diff", false, "win32");
    expect(winDetached.frame).toBe(true);
    expect(winDetached.transparent).toBe(false);
    expect(winDetached.titleBarStyle).toBeUndefined();
    expect(winDetached.trafficLightPosition).toBeUndefined();
    expect(winDetached.backgroundColor).toBeUndefined();
  });
});

describe("Detached window broadcast and system wake sidecar control", () => {
  it("broadcasts LINK_BATCH, PTY_BATCH, and theme HOST_EVENTs to main plus all live detached windows", () => {
    const mainWin = createFakeBroadcastWindow();
    const detachedCreated: FakeBroadcastDetachedWindow[] = [];
    const manager = new DetachedWindowManager<FakeBroadcastDetachedWindow>({
      createWindow() {
        const win = createFakeBroadcastWindow();
        detachedCreated.push(win);
        return win;
      },
    });

    manager.detachTab({ tabId: "tab-1", kind: "diff", title: "Changes" });
    manager.detachTab({ tabId: "tab-2", kind: "terminal", title: "Shell" });
    expect(manager.getAllWindows()).toHaveLength(2);

    detachedCreated[1]?.emitClosed();
    expect(manager.getAllWindows()).toHaveLength(1);

    const targets = collectLiveWindows(
      () => mainWin,
      () => manager.getAllWindows()
    );
    expect(targets).toHaveLength(2);

    broadcastToWindows(targets, SOLIR_IPC_CHANNELS.LINK_BATCH, [new Uint8Array([1, 2, 3])]);
    broadcastToWindows(targets, SOLIR_IPC_CHANNELS.PTY_BATCH, [
      { sessionId: "pty-1", data: new Uint8Array([65]) },
    ]);
    broadcastToWindows(targets, SOLIR_IPC_CHANNELS.HOST_EVENT, {
      type: "theme",
      shouldUseDarkColors: true,
      themeSource: "dark",
    });

    expect(mainWin.sent.map((m) => m.channel)).toEqual([
      SOLIR_IPC_CHANNELS.LINK_BATCH,
      SOLIR_IPC_CHANNELS.PTY_BATCH,
      SOLIR_IPC_CHANNELS.HOST_EVENT,
    ]);
    expect(detachedCreated[0]?.sent.map((m) => m.channel)).toEqual([
      SOLIR_IPC_CHANNELS.LINK_BATCH,
      SOLIR_IPC_CHANNELS.PTY_BATCH,
      SOLIR_IPC_CHANNELS.HOST_EVENT,
    ]);
    expect(detachedCreated[1]?.sent).toHaveLength(0);
  });

  it("writes system.wake NDJSON control message to solird stdin pipe", async () => {
    const dir = createTempDir();
    const capturePath = path.join(dir, "stdin-log.ndjson");
    const fakeBin = path.join(dir, "fake-solird.sh");
    fs.writeFileSync(
      fakeBin,
      [
        "#!/bin/sh",
        "IFS= read -r first_line",
        `printf '%s\\n' "$first_line" >> ${JSON.stringify(capturePath)}`,
        `printf '{"ready":true,"socket":"%s","epoch":1,"daemonPubKey":"pub"}\\n' "$2"`,
        "while IFS= read -r line; do",
        `  printf '%s\\n' "$line" >> ${JSON.stringify(capturePath)}`,
        "done",
      ].join("\n"),
      { mode: 0o755 }
    );

    const prevBin = process.env.SOLIRD_BIN;
    process.env.SOLIRD_BIN = fakeBin;
    const sidecar = new SolirdSidecar(dir);
    try {
      await sidecar.start({
        devicePubKey: "dev-pub",
        hostName: "ElectronTest",
        initialSecrets: {},
        readyTimeoutMs: 3000,
      });
      sidecar.notifySystemWake();
      await sidecar.stop(2000);
    } finally {
      if (prevBin === undefined) {
        delete process.env.SOLIRD_BIN;
      } else {
        process.env.SOLIRD_BIN = prevBin;
      }
    }

    const lines = fs
      .readFileSync(capturePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const wakeMsg = lines[lines.length - 1];
    expect(wakeMsg?.type).toBe("system.wake");
    expect(wakeMsg?.op).toBe("system.wake");
  });
});
