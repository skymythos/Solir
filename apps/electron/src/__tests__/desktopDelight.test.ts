import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPSHOT_AX_TREE_MAX_BYTES,
  captureAppshot,
  parseAppshotRequest,
  type AppshotWindowSource,
} from "../main/appshotsService";
import {
  buildDetachedTabUrl,
  DetachedWindowManager,
  type DetachedHostWindow,
  type DetachedWindowSpec,
} from "../main/detachedWindowManager";
import {
  applyEngineeringDictionary,
  DEFAULT_ENGINEERING_DICTIONARY,
  detectLocalDictationEngine,
  OfflineDictationService,
  transcribeLocal,
} from "../main/offlineDictation";
import { LiveDictationController } from "../main/liveDictationSession";
import type { LiveDictationEvent } from "../shared/bridgeContract";
import {
  buildMiniOverlayUrl,
  MINI_OVERLAY_SHORTCUT,
  MiniOverlayCoordinator,
  shouldMountTray,
  shouldRegisterGlobalShortcuts,
  TrayStatusModel,
  type OverlayHostWindow,
} from "../main/overlayAndTray";

interface FakeDetachedWindow extends DetachedHostWindow {
  readonly spec: DetachedWindowSpec;
  destroyed: boolean;
  focusCount: number;
  showCount: number;
  closeCount: number;
  emitClosed(): void;
}

interface FakeOverlayWindow extends OverlayHostWindow {
  readonly url: string;
  destroyed: boolean;
  visible: boolean;
  focusCount: number;
  closeCount: number;
}

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-delight-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createFakeDetachedWindow(
  spec: DetachedWindowSpec,
  emitOnClose: boolean
): FakeDetachedWindow {
  const closedListeners: Array<() => void> = [];
  const win: FakeDetachedWindow = {
    spec,
    destroyed: false,
    focusCount: 0,
    showCount: 0,
    closeCount: 0,
    isDestroyed() {
      return win.destroyed;
    },
    focus() {
      win.focusCount += 1;
    },
    show() {
      win.showCount += 1;
    },
    close() {
      win.closeCount += 1;
      win.destroyed = true;
      if (emitOnClose) {
        win.emitClosed();
      }
    },
    once(_event, listener) {
      closedListeners.push(listener);
    },
    emitClosed() {
      win.destroyed = true;
      const snapshot = closedListeners.splice(0, closedListeners.length);
      for (const listener of snapshot) listener();
    },
  };
  return win;
}

function createFakeOverlayWindow(url: string): FakeOverlayWindow {
  const closedListeners: Array<() => void> = [];
  const win: FakeOverlayWindow = {
    url,
    destroyed: false,
    visible: false,
    focusCount: 0,
    closeCount: 0,
    isDestroyed() {
      return win.destroyed;
    },
    isVisible() {
      return win.visible;
    },
    show() {
      win.visible = true;
    },
    hide() {
      win.visible = false;
    },
    focus() {
      win.focusCount += 1;
    },
    close() {
      win.closeCount += 1;
      win.visible = false;
      win.destroyed = true;
      const snapshot = closedListeners.splice(0, closedListeners.length);
      for (const listener of snapshot) listener();
    },
    once(_event, listener) {
      closedListeners.push(listener);
    },
  };
  return win;
}

describe("DetachedWindowManager", () => {
  it("detaches tabs with expected URL, focuses existing windows, restores once, handles user close, and disposes cleanly", () => {
    const created: FakeDetachedWindow[] = [];
    const closedTabIds: string[] = [];

    const manager = new DetachedWindowManager<FakeDetachedWindow>({
      createWindow(spec) {
        const win = createFakeDetachedWindow(spec, true);
        created.push(win);
        return win;
      },
      onClosed(tabId) {
        closedTabIds.push(tabId);
      },
    });

    expect(buildDetachedTabUrl("tab-diff-1", "diff")).toBe(
      "solir://app/index.html?detachedTabId=tab-diff-1&detachedKind=diff"
    );

    expect(manager.detachTab({ tabId: "tab-diff-1", kind: "diff", title: "Changes" })).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]?.spec.url).toBe(
      "solir://app/index.html?detachedTabId=tab-diff-1&detachedKind=diff"
    );
    expect(created[0]?.spec.title).toBe("Changes");
    expect(manager.hasTab("tab-diff-1")).toBe(true);

    expect(manager.detachTab({ tabId: "tab-diff-1", kind: "diff", title: "Changes" })).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]?.focusCount).toBe(1);
    expect(created[0]?.showCount).toBe(1);

    expect(manager.restoreTab("tab-diff-1")).toBe(true);
    expect(created[0]?.closeCount).toBe(1);
    expect(manager.hasTab("tab-diff-1")).toBe(false);
    expect(closedTabIds).toEqual(["tab-diff-1"]);

    expect(manager.detachTab({ tabId: "tab-term-2", kind: "terminal", title: "Shell" })).toBe(true);
    expect(manager.detachTab({ tabId: "tab-files-3", kind: "files", title: "Files" })).toBe(true);
    expect(manager.size).toBe(2);

    created[1]?.emitClosed();
    expect(manager.hasTab("tab-term-2")).toBe(false);
    expect(closedTabIds).toEqual(["tab-diff-1", "tab-term-2"]);

    manager.disposeAll();
    expect(manager.size).toBe(0);
    expect(created[2]?.closeCount).toBe(1);
    expect(closedTabIds).toEqual(["tab-diff-1", "tab-term-2"]);
  });
});

describe("MiniOverlayCoordinator & TrayStatusModel", () => {
  it("toggles overlay visibility, forwards submitted prompts to main window, and guards automated env", () => {
    const created: FakeOverlayWindow[] = [];
    const submittedPrompts: string[] = [];
    let mainFocused = 0;

    const coordinator = new MiniOverlayCoordinator<FakeOverlayWindow>({
      createWindow(url) {
        const win = createFakeOverlayWindow(url);
        created.push(win);
        return win;
      },
      onFocusMainWindow() {
        mainFocused += 1;
      },
      onPromptSubmit(prompt) {
        submittedPrompts.push(prompt);
      },
    });

    expect(buildMiniOverlayUrl()).toBe("solir://app/index.html?overlay=1");
    expect(coordinator.isVisible).toBe(false);

    expect(coordinator.toggle()).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]?.url).toBe("solir://app/index.html?overlay=1");
    expect(coordinator.isVisible).toBe(true);

    expect(coordinator.toggle()).toBe(false);
    expect(coordinator.isVisible).toBe(false);

    expect(coordinator.toggle()).toBe(true);
    expect(coordinator.submitPrompt("   ")).toBe(false);
    expect(coordinator.submitPrompt("  run cargo check  ")).toBe(true);
    expect(coordinator.isVisible).toBe(false);
    expect(mainFocused).toBe(1);
    expect(submittedPrompts).toEqual(["run cargo check"]);

    coordinator.dispose();
    expect(created[0]?.closeCount).toBe(1);

    expect(shouldRegisterGlobalShortcuts({})).toBe(true);
    expect(shouldRegisterGlobalShortcuts({ SOLIR_SKIP_GLOBAL_SHORTCUTS: "1" })).toBe(false);
    expect(shouldRegisterGlobalShortcuts({ SOLIR_SKIP_QUIT_CONFIRM: "1" })).toBe(false);
    expect(shouldMountTray({})).toBe(true);
    expect(shouldMountTray({ SOLIR_SKIP_QUIT_CONFIRM: "1" })).toBe(false);
  });

  it("tracks tray counts, deduplicates updates, and builds complete menu descriptor", () => {
    const model = new TrayStatusModel();
    expect(model.formatBadgeTitle()).toBe("");
    expect(model.update({ activeRuns: 0, pendingApprovals: 0 })).toBe(false);

    expect(model.update({ activeRuns: 2, pendingApprovals: 1 })).toBe(true);
    expect(model.update({ activeRuns: 2, pendingApprovals: 1 })).toBe(false);
    expect(model.formatSummaryLine()).toBe("2 active runs · 1 pending approval");
    expect(model.formatBadgeTitle()).toBe(" 2 · !1");
    expect(model.formatTooltip()).toBe("Solir — 2 active runs · 1 pending approval");

    const menu = model.buildMenuDescriptor();
    expect(menu.find((item) => item.id === "open-solir")?.label).toBe("Open Solir");
    const overlayItem = menu.find((item) => item.id === "toggle-overlay");
    expect(overlayItem?.label).toBe("Toggle Mini Overlay");
    expect(overlayItem?.accelerator).toBe(MINI_OVERLAY_SHORTCUT);
    expect(menu.find((item) => item.id === "summary")?.label).toBe(
      "2 active runs · 1 pending approval"
    );
    expect(menu.find((item) => item.id === "open-approvals")?.label).toBe("Open Approvals (1)");
    expect(menu.find((item) => item.id === "quit")?.label).toBe("Quit Solir");
  });
});

describe("AppshotsService", () => {
  it("parses requests at L0 and captures screenshot, ax_tree, and both modes locally without cloud upload", async () => {
    expect(parseAppshotRequest({ mode: "screenshot", targetTitle: "  Xcode  " })).toEqual({
      mode: "screenshot",
      targetTitle: "Xcode",
    });
    expect(() => parseAppshotRequest({ mode: "invalid" })).toThrow();

    const sources: readonly AppshotWindowSource[] = [
      { name: "Terminal — zsh", thumbnailDataUrl: "data:image/png;base64,TERM" },
      { name: "Xcode — Solir.xcodeproj", thumbnailDataUrl: "data:image/png;base64,XCODE" },
    ];
    let screenshotCalls = 0;
    let axCalls = 0;
    const deps = {
      platform: "darwin" as const,
      now: () => 1700000000000,
      getWindowSources: async () => {
        screenshotCalls += 1;
        return sources;
      },
      readMacAxTree: async (title?: string) => {
        axCalls += 1;
        return `app: ${title ?? "Frontmost"}\n- AXButton: Run\n${"x".repeat(APPSHOT_AX_TREE_MAX_BYTES + 200)}`;
      },
    };

    const shotOnly = await captureAppshot({ mode: "screenshot", targetTitle: "xcode" }, deps);
    expect(shotOnly.ok).toBe(true);
    expect(shotOnly.windowTitle).toBe("Xcode — Solir.xcodeproj");
    expect(shotOnly.screenshotDataUrl).toBe("data:image/png;base64,XCODE");
    expect(shotOnly.axTreeSummary).toBeNull();
    expect(shotOnly.localOnlyGuaranteed).toBe(true);
    expect(screenshotCalls).toBe(1);
    expect(axCalls).toBe(0);

    const axOnly = await captureAppshot({ mode: "ax_tree", targetTitle: "Xcode" }, deps);
    expect(axOnly.ok).toBe(true);
    expect(axOnly.screenshotDataUrl).toBeNull();
    expect(axOnly.axTreeSummary).not.toBeNull();
    expect(Buffer.byteLength(axOnly.axTreeSummary ?? "", "utf8")).toBeLessThanOrEqual(
      APPSHOT_AX_TREE_MAX_BYTES
    );
    expect(axOnly.localOnlyGuaranteed).toBe(true);
    expect(screenshotCalls).toBe(1);
    expect(axCalls).toBe(1);

    const both = await captureAppshot({ mode: "both", targetTitle: "Terminal" }, deps);
    expect(both.ok).toBe(true);
    expect(both.windowTitle).toBe("Terminal — zsh");
    expect(both.screenshotDataUrl).toBe("data:image/png;base64,TERM");
    expect(both.axTreeSummary).toContain("app: Terminal");
    expect(both.localOnlyGuaranteed).toBe(true);
    expect(screenshotCalls).toBe(2);
    expect(axCalls).toBe(2);
  });
});

describe("OfflineDictationService", () => {
  it("persists dictionary atomically with 0600 permissions, substitutes on word boundaries, and guarantees offline execution", async () => {
    const tempHome = createTempDir();
    const service = new OfflineDictationService({
      solirHome: tempHome,
      platform: "darwin",
      findBinary: () => null,
    });

    expect(service.dictionaryPath).toBe(path.join(tempHome, "meta", "dictation_dictionary.json"));
    expect(service.getDictionary()).toEqual(DEFAULT_ENGINEERING_DICTIONARY);

    const initialStatus = service.getStatus();
    expect(initialStatus.available).toBe(true);
    expect(initialStatus.engine).toBe("apple-sf-speech");
    expect(initialStatus.offlineGuaranteed).toBe(true);
    expect(initialStatus.cloudUploadBlocked).toBe(true);

    const updated = service.setDictionary([
      ...DEFAULT_ENGINEERING_DICTIONARY,
      { spoken: "stave store", replacement: "StaveStore" },
    ]);
    expect(updated).toHaveLength(5);
    expect(fs.existsSync(service.dictionaryPath)).toBe(true);
    if (process.platform !== "win32") {
      const mode = fs.statSync(service.dictionaryPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const reloaded = new OfflineDictationService({
      solirHome: tempHome,
      platform: "darwin",
      findBinary: () => null,
    });
    expect(reloaded.getDictionary()).toEqual(updated);

    const sub = applyEngineeringDictionary(
      "So Leer uses proto buf and work tree with clef, not clefs or myclef, plus stave store.",
      reloaded.getDictionary()
    );
    expect(sub.text).toBe(
      "Solir uses Protobuf and worktree with Clef, not clefs or myclef, plus StaveStore."
    );
    expect(sub.substitutionsApplied).toBe(5);

    const wavPath = path.join(tempHome, "sample.wav");
    fs.writeFileSync(wavPath, Buffer.from("RIFF"));
    const whisperRes = await transcribeLocal(wavPath, reloaded.getDictionary(), {
      platform: "linux",
      findBinary: () => "/usr/local/bin/whisper-cli",
      runWhisper: async () => "open so leer work tree",
    });
    expect(whisperRes.engine).toBe("whisper-local");
    expect(whisperRes.text).toBe("open Solir worktree");
    expect(whisperRes.offlineGuaranteed).toBe(true);
    expect(whisperRes.cloudUploadBlocked).toBe(true);

    expect(detectLocalDictationEngine({ platform: "linux", findBinary: () => null })).toEqual({
      available: false,
      engine: "dictionary-only",
      binaryPath: null,
    });
  });

  it("streams live on-device dictation NDJSON events and applies engineering dictionary in real time", async () => {
    const tempDir = createTempDir();
    const helperPath = path.join(tempDir, "fake-solir-speech.sh");
    fs.writeFileSync(
      helperPath,
      [
        "#!/bin/sh",
        'echo \'{"type":"ready"}\'',
        'echo \'{"type":"partial","text":"open so leer proto buf"}\'',
        'echo \'{"type":"final","text":"open so leer proto buf work tree"}\'',
      ].join("\n"),
      { mode: 0o755 }
    );

    const events: LiveDictationEvent[] = [];
    const done = new Promise<void>((resolve) => {
      const controller = new LiveDictationController({
        getDictionary: () => DEFAULT_ENGINEERING_DICTIONARY,
        applyDictionary: (raw, entries) => applyEngineeringDictionary(raw, entries).text,
        emitEvent(ev) {
          events.push(ev);
          if (ev.type === "stopped") resolve();
        },
        resolveBinary: () => helperPath,
      });
      const started = controller.start("en-US");
      expect(started.ok).toBe(true);
      expect(started.engine).toBe("apple-sf-speech");
    });

    await done;
    expect(events.some((e) => e.type === "ready")).toBe(true);
    expect(events.some((e) => e.type === "partial" && e.text === "open Solir Protobuf")).toBe(true);
    expect(
      events.some((e) => e.type === "final" && e.text === "open Solir Protobuf worktree")
    ).toBe(true);
  });
});
