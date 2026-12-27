import { describe, expect, it } from "vite-plus/test";
import type { ViewStorage } from "./state/viewTypes";
import {
  DEFAULT_SHORTCUTS,
  customizeShortcuts,
  loadShortcuts,
  rankShortcuts,
  recordShortcut,
  saveShortcuts,
} from "./state/workspaceShortcuts";
import { validShortcutOrder } from "./types/workbench";

const week = 7 * 24 * 60 * 60 * 1000;
const now = 3 * week;
const desktop = ["sidechat", "diff", "terminal", "files", "browser", "tasks"].map((id) => ({ id }));
const plugin = "plugin:tools:calendar";

function preferences(): ViewStorage {
  const entries = new Map<string, string>();
  return {
    windowId: "main",
    storage: {
      getString: (key) => entries.get(key) ?? null,
      setString: (key, text) => {
        entries.set(key, text);
      },
      remove: (key) => {
        entries.delete(key);
      },
    },
  };
}

describe("Workspace shortcuts", () => {
  it("chooses the available actions once, reserves the review spot for changes and never invents host tools", () => {
    const { shortcuts } = rankShortcuts([...desktop, ...desktop], DEFAULT_SHORTCUTS, true, now);
    expect(shortcuts.map((t) => t.id)).toEqual(["sidechat", "diff", "terminal", "files"]);
    const idle = rankShortcuts(desktop, DEFAULT_SHORTCUTS, false, now);
    expect(idle.shortcuts.map((t) => t.id)).toEqual(["sidechat", "terminal", "files", "browser"]);
    const local = desktop.filter((t) => !["terminal", "browser"].includes(t.id));
    expect(rankShortcuts(local, DEFAULT_SHORTCUTS, false, now).shortcuts.map((t) => t.id)).toEqual([
      "sidechat",
      "files",
      "diff",
      "tasks",
    ]);
  });

  it("ranks by the last seven days and caps history without recording any search content", () => {
    let prefs = recordShortcut(DEFAULT_SHORTCUTS, "browser", now - week + 1);
    expect(rankShortcuts(desktop, prefs, true, now).shortcuts[0]?.id).toBe("browser");
    expect(rankShortcuts(desktop, prefs, true, now + 1).shortcuts[0]?.id).toBe("sidechat");
    for (let i = 0; i < 550; i++) prefs = recordShortcut(prefs, "tasks", now + i);
    expect(prefs.clicks).toHaveLength(512);
    expect(prefs.clicks.at(-1)).toEqual({ id: "tasks", at: now + 549 });
  });

  it("surfaces the newest plugin for two weeks unless the user has made a manual selection", () => {
    const tools = [
      ...desktop,
      { id: plugin, installedAt: now - week },
      { id: "plugin:tools:notes", installedAt: now - 2 * week + 1 },
    ];
    const featured = rankShortcuts(tools, DEFAULT_SHORTCUTS, true, now);
    expect(featured.shortcuts[3]?.id).toBe(plugin);
    expect(featured.newIds.size).toBe(2);
    expect(rankShortcuts(tools, DEFAULT_SHORTCUTS, true, now + week).newIds.size).toBe(0);
    const empty = customizeShortcuts(
      DEFAULT_SHORTCUTS,
      tools.map((t) => t.id),
      []
    );
    expect(rankShortcuts(tools, empty, true, now).shortcuts).toEqual([]);
  });

  it("retains unavailable pins while editing, shares no preferences across windows and resets cleanly", () => {
    const storage = preferences();
    const initial = customizeShortcuts(
      DEFAULT_SHORTCUTS,
      ["browser", "terminal", "files", "tasks"],
      ["terminal", "files"]
    );
    const edited = customizeShortcuts(initial, ["tasks", "files"], ["tasks", "files"]);
    saveShortcuts(storage, recordShortcut(edited, "browser", now));
    const loaded = loadShortcuts(storage, now);
    expect(rankShortcuts(desktop, loaded, true, now).shortcuts.map((t) => t.id)).toEqual([
      "terminal",
      "tasks",
      "files",
    ]);
    expect(loadShortcuts({ ...storage, windowId: "other" }, now)).toBe(DEFAULT_SHORTCUTS);
    expect(loadShortcuts(storage, now + week).clicks).toEqual([]);
    saveShortcuts(storage, DEFAULT_SHORTCUTS);
    expect(loadShortcuts(storage)).toBe(DEFAULT_SHORTCUTS);
  });

  it("rejects unknown actions, duplicate IDs and dangling pins at the boundary", () => {
    expect(validShortcutOrder(["terminal", "terminal"], [])).toBe(false);
    expect(validShortcutOrder(["plugin"], ["plugin"])).toBe(false);
    expect(validShortcutOrder([plugin], ["browser"])).toBe(false);
    expect(validShortcutOrder(["__proto__"], [])).toBe(false);
    expect(validShortcutOrder(["plugin:a:bad id"], [])).toBe(false);
    expect(validShortcutOrder(["plugin:a%3Ab:c"], [])).toBe(true);
    const storage = preferences();
    for (const raw of ["{", "null", '{"order":["files"],"pins":["terminal"],"clicks":[]}']) {
      storage.storage.setString("solir.shortcuts.v1:main", raw);
      expect(loadShortcuts(storage)).toBe(DEFAULT_SHORTCUTS);
    }
    storage.storage.setString(
      "solir.shortcuts.v1:main",
      JSON.stringify({
        order: [],
        pins: null,
        clicks: [
          null,
          { at: now, id: plugin },
          { at: now + 1, id: "files" },
          { at: now, id: "private/file.ts" },
        ],
      })
    );
    expect(loadShortcuts(storage, now).clicks).toEqual([{ at: now, id: plugin }]);
  });
});
