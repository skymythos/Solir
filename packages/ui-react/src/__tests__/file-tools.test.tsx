import { parseDelimitedGrid } from "../primitives/csvParser";
import { describe, expect, it } from "vite-plus/test";
import { ChangeSet, Text } from "@codemirror/state";
import { comparisonText } from "../primitives/comparisonText";
import { editorSource, editorText } from "../primitives/editorSource";
import { findMatches, MATCH_LIMIT, replaceMatches } from "../primitives/findMatches";
import { treeEntries, visibleEntries } from "../components/workbench/treeEntries";

const literal = { query: "view", sensitive: false, whole: false, regex: false };

describe("file operations", () => {
  it("keeps ragged CSV rows sparse even when one row spans many columns", () => {
    const grid = parseDelimitedGrid(
      "\uFEFFa,b\nshort\n" + ",".repeat(4999) + "value\n" + "small\n".repeat(40)
    );
    expect(grid.headers).toHaveLength(5000);
    expect(grid.rows[0]).toEqual(["short"]);
    expect(grid.rows[1]?.at(-1)).toBe("value");
    expect(grid.rows.at(-1)).toEqual(["small"]);
  });
  it("keeps normalized editor positions and unchanged line endings across a multi-edit", () => {
    const source = "before\r\nfirst\nsecond\r\nend\r";
    const doc = Text.of(editorText(source).split("\n"));
    const changes = ChangeSet.of(
      [
        { from: 2, to: 4, insert: "A\nB" },
        { from: doc.line(3).from, to: doc.line(3).to, insert: "third" },
      ],
      doc.length
    );
    const next = changes.apply(doc).toString();
    expect(editorSource(source, next, changes)).toBe("beA\r\nBre\r\nfirst\nthird\r\nend\r");
    expect(editorSource("a\r\n", "b\nc\n")).toBe("b\r\nc\r\n");
    expect(editorSource("a\n", "b\nc\n")).toBe("b\nc\n");
  });

  it("reconstructs the starting document from insertions, deletions and missing newlines", () => {
    const patch = [
      "@@ -0,0 +1,2 @@",
      "+zero",
      "+begin",
      "@@ -2,2 +3,0 @@",
      "-retired",
      "-retired too",
      "@@ -5 +5 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const current = "zero\r\nbegin\r\none\r\nfour\r\nnew";
    expect(comparisonText(current, patch).original).toBe("one\nretired\nretired too\nfour\nold");
    expect(comparisonText(current + "\n", patch).error).toBe("viewer.compareMissing");
    expect(comparisonText(current, patch.replace("+new", "+stale")).error).toBe(
      "viewer.compareMissing"
    );
    expect(comparisonText(current, patch.replace("-2,2", "-2,1")).error).toBe(
      "viewer.compareMissing"
    );
    expect(comparisonText(current, patch.replace("-2,2", "-4,2")).error).toBe(
      "viewer.compareMissing"
    );
  });

  it("allows a draft without a Git patch and refuses incomplete or excessive input", () => {
    expect(comparisonText("a\r\n", undefined)).toEqual({ original: "a\n" });
    expect(comparisonText("a", "")).toEqual({ error: "viewer.compareMissing" });
    expect(comparisonText("a", "@@ -0,0 +1 @@\n+a\n... (truncated)")).toEqual({
      error: "viewer.compareMissing",
    });
    expect(comparisonText("a".repeat(524289), undefined)).toEqual({ error: "viewer.compareLarge" });
    expect(comparisonText("... (truncated)\n", "@@ -0,0 +1 @@\n+... (truncated)\n")).toEqual({
      original: "",
    });
  });

  it("matches literal metacharacters and Unicode word boundaries", () => {
    const whole = { ...literal, whole: true };
    expect(findMatches("View views preview VIEW_", whole).hits).toEqual([{ from: 0, to: 4 }]);
    expect(findMatches("View views preview VIEW_", { ...whole, sensitive: true }).hits).toEqual([]);
    expect(findMatches("view\u{10400} \u{10400}view view\u0301", whole).hits).toEqual([]);
    expect(findMatches("[a]+ [a]", { ...literal, query: "[a]+" }).hits).toEqual([
      { from: 0, to: 4 },
    ]);
    const many = findMatches("view".repeat(MATCH_LIMIT + 1), literal);
    expect(many.hits).toHaveLength(MATCH_LIMIT);
    expect(many.clipped).toBe(true);
  });

  it("uses captured groups, literal dollars and optional groups in replacements", () => {
    const text = "alpha beta";
    const flags = { ...literal, regex: true, query: "(alpha|bet)(a)?" };
    const result = findMatches(text, flags);
    expect(replaceMatches(text, result.hits, "$1-$2 $$ [$&]")).toBe(
      "alpha- $ [alpha] bet-a $ [beta]"
    );
    expect(replaceMatches("view", findMatches("view", literal).hits, "$&")).toBe("$&");
    expect(findMatches(text, { ...flags, query: "[" }).failure).toBe("invalid");
    expect(findMatches(text, { ...flags, query: "^" }).hits).toEqual([]);
  });

  it("reveals files by path with numeric ordering and independent folded directories", () => {
    const files = ["src/Search.ts", "old/Search.ts", "src/10.ts", "src/2.ts"].map((path) => ({
      path,
      name: path.split("/").at(-1)!,
      kind: "file" as const,
      size: 12,
    }));
    const diffs = [
      { path: "old/Search.ts", added: 1, deleted: 1, patch: "" },
      { path: "old/removed.ts", added: 0, deleted: 4, patch: "" },
    ];
    const entries = treeEntries(files, diffs, false, "");
    expect(visibleEntries(entries, ["old"]).map((item) => item.path)).toEqual([
      "old",
      "src",
      "src/2.ts",
      "src/10.ts",
      "src/Search.ts",
    ]);
    expect(treeEntries(files, diffs, true, "SEAR").map((item) => item.path)).toEqual([
      "old",
      "old/Search.ts",
    ]);
    expect(entries.find((item) => item.path === "old/removed.ts")?.change).toEqual(diffs[1]);
  });
});
