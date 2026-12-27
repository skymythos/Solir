import { describe, it, expect } from "vite-plus/test";
import { parseIntentAtBoundary } from "./intents/parse";
import { parseLibraryEdit, parsePageAction } from "./types/browserActions";
import { parseToolOptions } from "./types/parseToolOptions";
import {
  EMPTY_LIBRARY,
  parseLibrary,
  rememberVisit,
  updateLibrary,
  type Library,
} from "./state/browserLibrary";
import { bookmarkUrl, type Bookmark } from "./types/bookmarks";
import { DEVICE_PRESETS, deviceLayout, deviceSize } from "./types/browserDevices";
import { reviewKey, scopedReview } from "./state/toolViews";

const folder: Bookmark = { id: "root", name: "Docs", parent: "", url: null };
const nested: Bookmark = { id: "nested", name: "Guides", parent: "root", url: null };
const page: Bookmark = {
  id: "saved",
  name: "Readme",
  parent: "nested",
  url: "https://example.org/guide",
};
const favorite: Bookmark = {
  id: "top",
  parent: "",
  name: "Help",
  url: "https://help.example.org/",
};
const library: Library = { bar: true, entries: [folder, nested, page, favorite], history: [] };

const parseStyle = (style: unknown) =>
  parseIntentAtBoundary({
    kind: "browser.adjustAnnotation",
    id: "annotation",
    adjusting: true,
    style,
  } as import("./intents/types").AppIntent);

describe("Browser style adjustment contract", () => {
  it("accepts only supported concrete values and rejects page code, URLs and invalid dimensions", () => {
    expect(
      parseStyle({
        fontSize: "18px",
        color: "#112233fc",
        text: "Test",
        marginLeft: "-5px",
        alignItems: "center",
      }).ok
    ).toBe(true);
    for (const style of [
      { backgroundImage: "url(x)" },
      { position: "fixed" },
      { color: "red" },
      { borderWidth: "1em" },
      { width: "9999px" },
      { fontSize: "-20px" },
      { text: "x".repeat(257) },
      { paddingTop: "var(--width)" },
      { margin: "0" },
      { color: "url(abc)" },
      [],
      null,
    ]) {
      expect(parseStyle(style).ok).toBe(false);
    }
  });
});
describe("Device emulation geometry", () => {
  it("preserves CSS breakpoint widths and heights across both orientations", () => {
    const sizes = DEVICE_PRESETS.flatMap(({ width, height }) => [
      { width, height },
      { width: height, height: width },
    ]);
    for (const target of sizes) {
      for (const width of [320, 390, 540, 680, 880]) {
        const frame = deviceLayout({ width, height: 690 }, target);
        expect(frame.width).toBeLessThanOrEqual(width - 40);
        expect(frame.height).toBeLessThanOrEqual(670);
        expect(Math.floor(frame.width / frame.scale)).toBe(target.width);
        expect(Math.floor(frame.height / frame.scale)).toBe(target.height);
      }
    }
  });
  it("clamps the responsive viewport to supported dimensions and hides collapsed panes", () => {
    expect(deviceSize({ width: 40000, height: -2 })).toEqual({ width: 4096, height: 160 });
    expect(deviceSize({ height: 40000, width: 0 })).toEqual({ width: 240, height: 4096 });
    expect(deviceLayout({ width: 0, height: 0 }, DEVICE_PRESETS[0])).toEqual({
      width: 0,
      height: 0,
      scale: 1,
    });
  });
});

describe("Browser library boundaries", () => {
  it("rebuilds only valid local bookmarks, normalizes URLs, and never loads persisted history", () => {
    const raw = {
      bar: true,
      history: [favorite],
      entries: [
        folder,
        { ...favorite, url: "https://HELP.EXAMPLE.org" },
        { ...page, url: "data:text/plain,x" },
      ],
    };
    expect(parseLibrary(JSON.stringify(raw))).toEqual({
      bar: true,
      entries: [folder, favorite],
      history: [],
    });
    expect(parseLibrary("{")).toEqual(EMPTY_LIBRARY);
    for (const url of [
      "file:///home/user",
      "https://user:pass@example.org",
      "javascript:void(0)",
      "about:blank",
    ])
      expect(bookmarkUrl(url)).toBeUndefined();
  });
  it("rejects cycles, duplicate identifiers, dangling parents and excessive depth", () => {
    const deep = Array.from({ length: 19 }, (_, i) => ({
      ...folder,
      id: "n" + i,
      parent: (i && "n" + (i - 1)) || "",
    }));
    for (const entries of [
      [folder, folder],
      [nested],
      [{ ...folder, parent: nested.id }, nested],
      deep,
      [favorite, { ...page, parent: favorite.id }],
    ]) {
      expect(parseLibrary(JSON.stringify({ bar: true, entries }))).toEqual(EMPTY_LIBRARY);
    }
    expect(
      parseLibraryEdit({ action: "move", id: "saved", parent: "nested", before: "saved" })
    ).toBeUndefined();
    expect(
      updateLibrary(library, { action: "move", id: "root", parent: "nested", before: "" })
    ).toBeUndefined();
    expect(
      updateLibrary(library, { action: "move", id: "top", parent: "gone", before: "" })
    ).toBeUndefined();
  });
  it("moves pages before a sibling and promotes children in place when removing a folder", () => {
    const moved = updateLibrary(library, {
      action: "move",
      id: "top",
      parent: "nested",
      before: "saved",
    });
    expect(moved?.entries.map((item) => item.name)).toEqual(["Docs", "Guides", "Help", "Readme"]);
    expect(moved?.entries[2]?.parent).toBe("nested");
    const kept = updateLibrary(library, { action: "remove", id: "root" });
    expect(kept?.entries).toEqual([{ ...nested, parent: "" }, page, favorite]);
    expect(updateLibrary(library, { action: "remove", id: "nested" })?.entries).toEqual([
      folder,
      { ...page, parent: "root" },
      favorite,
    ]);
    expect(updateLibrary(library, { action: "remove", id: "saved" })?.entries).toEqual([
      folder,
      nested,
      favorite,
    ]);
    expect(library.entries).toHaveLength(4);
  });
  it("removes query and fragment data, deduplicates navigation and forgets a single visit", () => {
    const first = rememberVisit(EMPTY_LIBRARY, "https://example.org/guide?view=raw#tip", "Guide");
    const second = rememberVisit(first, "https://example.org/guide?code=test", "New title");
    expect(second.history).toEqual([{ url: "https://example.org/guide", name: "New title" }]);
    const next = rememberVisit(second, "https://other.example/", "https://other.example/?secret=x");
    expect(next.history[0]?.name).toBe("other.example");
    expect(updateLibrary(next, { action: "forget", url: "https://other.example/" })).toEqual(
      second
    );
    expect(updateLibrary(next, { action: "forget", url: "" })).toEqual(EMPTY_LIBRARY);
  });
});

describe("Tool command boundaries", () => {
  it("retains typed values only and limits page actions and queries", () => {
    expect(parsePageAction({ action: "zoom", factor: 1.1, script: "ignore" })).toEqual({
      action: "zoom",
      factor: 1.1,
    });
    for (const value of [NaN, 0.1, 4.01, "1", Infinity]) {
      expect(parsePageAction({ action: "zoom", factor: value })).toBeUndefined();
    }
    const find = {
      action: "find",
      requestId: "read-1",
      query: "layout",
      sensitive: true,
      backwards: false,
    };
    expect(parsePageAction(find)).toEqual(find);
    expect(parsePageAction({ ...find, query: "x".repeat(1025) })).toBeUndefined();
    expect(parsePageAction({ action: "evaluate" })).toBeUndefined();
    expect(
      parseIntentAtBoundary({
        kind: "browser.pageAction",
        tabId: "",
        command: { action: "stopLoading" },
      }).ok
    ).toBe(false);
  });
  it("does not accept non-tool state, malformed dimensions or later mutations", () => {
    for (const options of [
      { source: "HEAD" },
      { previewWidth: 2 },
      { previewHeight: 100.5 },
      { fontSize: 99 },
      { zoom: NaN },
      { tree: "yes" },
      { folded: [2] },
      { unrecognized: "x" },
      {},
    ]) {
      expect(parseToolOptions(options)).toBeUndefined();
    }
    const folded = ["src"];
    const options = parseToolOptions({ previewWidth: 390, previewHeight: 844, folded });
    folded.push("tests");
    expect(options?.folded).toEqual(["src"]);
  });
  it("distinguishes data requests from local review presentation", () => {
    expect(reviewKey({})).toBe(
      reviewKey({ source: "session", tree: true, diffMode: "split", viewed: ["a"] })
    );
    expect(scopedReview({ wrap: false })).toBe(false);
    expect(scopedReview({ fullContext: true })).toBe(true);
    expect(reviewKey({ source: "branch", base: "main" })).not.toBe(
      reviewKey({ source: "branch", base: "next" })
    );
    expect(reviewKey({ source: "staged" })).not.toBe(reviewKey({ source: "unstaged" }));
  });
});
