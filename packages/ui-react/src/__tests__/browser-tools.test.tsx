import { describe, it, expect } from "vite-plus/test";
import type { Library } from "@solir/stave";
import {
  browserSuggestions,
  displayAddress,
  inlinePreview,
  keyboardPreview,
} from "../components/workbench/browser/browserSuggestions";
const library: Library = {
  bar: true,
  entries: [{ id: "1", name: "Local guide", parent: "", url: "https://docs.example/guide" }],
  history: [
    { name: "Local recent", url: "https://example.org/guide" },
    { name: "Local saved", url: "https://docs.example/guide" },
  ],
};
describe("Browser address bar", () => {
  it("offers a search only for explicit user text and filters private addresses and unsupported schemes", () => {
    for (const text of [
      "/project/src",
      "src/settings",
      "folder\\index.html",
      "C:\\projects\\test",
      "~/private",
      "file:///private",
      "javascript:alert(1)",
      "https://user:pass@example.org",
      "me@example.org",
      "data:text/plain,hello",
    ]) {
      expect(browserSuggestions(text, library, true)).toEqual([]);
    }
    expect(browserSuggestions("Local guide & setup", library, false)[0]).toMatchObject({
      kind: "search",
      url: "https://www.google.com/search?q=Local%20guide%20%26%20setup",
    });
  });
  it("keeps local previews on HTTP and shows the original address when it cannot be shortened", () => {
    expect(browserSuggestions("localhost:5173/preview", library, false)[0]?.url).toBe(
      "http://localhost:5173/preview"
    );
    expect(displayAddress("https://docs.example/guide?q=1#part")).toBe(
      "docs.example/guide?q=1#part"
    );
    expect(displayAddress("http://localhost:123/")).toBe("http://localhost:123");
    expect(displayAddress("about:blank")).toBe("");
  });
  it("selects the untyped suffix and excludes partial title matches and query strings from inline completion", () => {
    const items = browserSuggestions("DoCs", library, true);
    const url = "https://docs.example/guide";
    const saved = items.find((v) => v.kind === "saved");
    if (!saved) throw new Error("Expected bookmark");
    expect(inlinePreview("DoCs", items)).toEqual({ url, value: "DoCs.example/guide", start: 4 });
    expect(inlinePreview("https://docs", items)?.start).toBe(12);
    expect(inlinePreview("guide", items)).toBeUndefined();
    expect(inlinePreview("docs", [{ ...saved, url: url + "?id=4" }])).toBeUndefined();
    expect(inlinePreview("docs", [{ ...saved, url: url + "#anchor" }])).toBeUndefined();
    expect(keyboardPreview("guide", saved)).toEqual({ url, value: url, start: 0 });
    expect(keyboardPreview("https://docs", saved)).toEqual({ url, value: url, start: 12 });
  });

  it("omits in-memory history in preview and avoids suggesting the same destination twice", () => {
    expect(browserSuggestions("Local", library, true).map((hit) => hit.kind)).toEqual([
      "search",
      "saved",
      "recent",
    ]);
    expect(browserSuggestions("Local", library, false).map((hit) => hit.kind)).toEqual([
      "search",
      "saved",
    ]);
    expect(browserSuggestions("docs.example/guide", library, true).map((hit) => hit.kind)).toEqual([
      "link",
    ]);
  });
});
