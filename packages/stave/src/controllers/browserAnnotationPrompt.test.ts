import { describe, expect, it } from "vite-plus/test";
import type { BrowserAnnotationItem } from "../state/viewTypes";
import { formatBrowserAnnotationsPrompt } from "./browserAnnotationSend";

function annotation(overrides: Partial<BrowserAnnotationItem>): BrowserAnnotationItem {
  return {
    id: "ann-1",
    tabId: "tab-1",
    url: "https://example.com/",
    selector: "#save",
    tagName: "button",
    textExcerpt: "Save changes",
    rect: { x: 12, y: 34, width: 120, height: 48 },
    comment: "Improve contrast.",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("formatBrowserAnnotationsPrompt", () => {
  it.each([
    {
      url: "https://private-user:private-password@example.com:8443/settings?private-key=private-value#private-fragment",
      page: "https://example.com:8443/settings",
    },
    {
      url: "http://private-user:private-password@example.com:8080?private-key=private-value#private-fragment",
      page: "http://example.com:8080/",
    },
  ])("retains only the origin and pathname for $page", ({ url, page }) => {
    const prompt = formatBrowserAnnotationsPrompt([annotation({ url })]);

    expect(prompt.split("\n")).toContain(`1. Page: ${page}`);
    expect(prompt).not.toContain("private-user");
    expect(prompt).not.toContain("private-password");
    expect(prompt).not.toContain("private-key");
    expect(prompt).not.toContain("private-value");
    expect(prompt).not.toContain("private-fragment");
  });

  it.each([
    ["file:///private-file.txt", "private-file.txt"],
    ["javascript:alert('private-script')", "private-script"],
    ["data:text/plain,private-data", "private-data"],
    ["chrome://private-settings", "private-settings"],
    ["about:private-page", "private-page"],
    ["/private-relative-path", "private-relative-path"],
    ["not a valid private-url", "private-url"],
  ])("redacts unsupported or invalid URL %s", (url, secret) => {
    const prompt = formatBrowserAnnotationsPrompt([annotation({ url })]);

    expect(prompt.split("\n")).toContain("1. Page: [private URL]");
    expect(prompt).not.toContain(url);
    expect(prompt).not.toContain(secret);
  });

  it("redacts an empty URL", () => {
    const prompt = formatBrowserAnnotationsPrompt([annotation({ url: "" })]);

    expect(prompt.split("\n")).toContain("1. Page: [private URL]");
  });

  it("preserves annotation details, default notes, numbering, and the extra prompt", () => {
    const items = [
      annotation({
        url: "https://example.com/settings?token=private-value",
        area: { x: 12, y: 34, width: 120, height: 48 },
        comment: "  Improve contrast.  ",
      }),
      annotation({
        id: "ann-2",
        url: "file:///private-file.txt",
        selector: "#heading",
        tagName: "h1",
        textExcerpt: "Settings",
        comment: " \t\n ",
      }),
      annotation({
        id: "ann-3",
        url: "http://example.com",
        selector: "#cancel",
        comment: "",
        textExcerpt: "",
      }),
    ];

    expect(formatBrowserAnnotationsPrompt(items, "  Review the entire flow.  ")).toBe(
      [
        "Browser UI Annotations (3):",
        "",
        "1. Page: https://example.com/settings",
        "   Element: <button> `#save`",
        "   Selection in viewport pixels: 12, 34, 120, 48 (x, y, width, height)",
        '   Text: "Save changes"',
        "   Note: Improve contrast.",
        "",
        "2. Page: [private URL]",
        "   Element: <h1> `#heading`",
        '   Text: "Settings"',
        "   Note: Inspect and improve this UI element.",
        "",
        "3. Page: http://example.com/",
        "   Element: <button> `#cancel`",
        "   Note: Inspect and improve this UI element.",
        "",
        "Review the entire flow.",
      ].join("\n")
    );
  });
});
