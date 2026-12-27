import { describe, expect, it } from "vite-plus/test";
import { indexReviewLines } from "../primitives/reviewRange";
import { buildSplitDiffRows } from "../primitives/diffPatch";
import {
  applyCommand,
  hunkPatches,
  matchReview,
  reviewLines,
  wordRanges,
} from "../primitives/diffReview";
import { reviewWindow } from "../components/workbench/useReviewLayout";

const lead = "diff --git a/app.ts b/app.ts\nindex 0123..abcd 100644\n--- a/app.ts\n+++ b/app.ts\n";
const first = "@@ -1,2 +1,2 @@\n import view from 'view'\n-view.old()\n+view.new()\n";
const second = "@@ -41 +41 @@\n-a\n+b\n\\ No newline at end of file\n";
const file = { path: "app.ts", patch: lead + first + second, added: 2, deleted: 2 };

describe("Inline review anchors", () => {
  const lines = reviewLines(file.path, file.patch);
  const { between, locate } = indexReviewLines(file.path, lines);
  const context = lines.find((line) => line.kind === "ctx")!.id;
  const add = lines.find((line) => line.kind === "add")!.id;
  const removed = lines.find((line) => line.kind === "del")!.id;
  it("moves in both directions on one side without attaching to the other copy", () => {
    const newer = between(add, context)!;
    expect(newer).toEqual(between(context, add));
    expect(newer.target).toMatchObject({
      lineStart: 1,
      lineNumber: 2,
      side: "new",
      lineText: " import view from 'view'\n+view.new()",
    });
    expect(locate(newer.target)).toEqual(newer);
    const old = between(removed, context)!;
    expect(old.target.side).toBe("old");
    expect([...old.ids]).toEqual([context, removed]);
    expect(between(add, removed)).toBeUndefined();
    expect(between(add, lines.find((line) => line.newLine === 41)!.id)).toBeUndefined();
  });
  it("rejects stale content, other files, and hidden context even at the same line number", () => {
    const anchor = between(context, add)!.target;
    expect(locate({ ...anchor, filePath: "other.ts" })).toBeUndefined();
    expect(locate({ ...anchor, lineText: "changed" })).toBeUndefined();
    expect(
      indexReviewLines(file.path, reviewLines(file.path, file.patch, true)).locate(anchor)
    ).toBeUndefined();
    expect(
      indexReviewLines(
        file.path,
        reviewLines(file.path, file.patch.replace("view.new()", "view.changed()"))
      ).locate(anchor)
    ).toBeUndefined();
  });
});

describe("change review", () => {
  it("slices exact Git hunks by source row even when headers or imports are hidden", () => {
    const patches = hunkPatches(file);
    expect([...patches.values()]).toEqual([lead + first, lead + second]);
    const lines = reviewLines(file.path, file.patch, true);
    expect(lines.filter((line) => line.kind === "hunk").map((line) => line.id)).toEqual([
      ...patches.keys(),
    ]);
    expect(lines.find((line) => line.kind === "add")?.newLine).toBe(2);
    expect(lines.at(-1)?.kind).toBe("meta");
    expect(
      hunkPatches({ ...file, patch: file.patch.replace("index ", "old mode 100644\nindex ") }).size
    ).toBe(0);
  });

  it("groups changed words and search matches by line identity, avoiding duplicate split context", () => {
    const lines = reviewLines(file.path, file.patch);
    const ranges = wordRanges(buildSplitDiffRows(lines));
    for (const line of lines.filter((item) => item.text.includes("view."))) {
      const marks = ranges.get(line.id);
      expect(marks).toMatchObject([{ from: 5, to: 8 }]);
    }
    const flags = { query: "view", whole: false, sensitive: false, regex: false };
    const found = matchReview([file], flags);
    expect(found.hits).toHaveLength(4);
    expect([...found.byLine.values()].map((items) => items.length)).toEqual([2, 1, 1]);
    expect(matchReview([file], flags, true).hits).toHaveLength(2);
  });

  it("keeps patch text literal and never offers an apply command for unavailable data", () => {
    const patch = lead + "@@ -1 +1 @@\n-old\n+echo $(echo unsafe) ... (truncated)\n";
    expect(applyCommand([{ ...file, patch }])).toBe(
      "git apply - <<'SOLIR_PATCH'\n" + patch + "SOLIR_PATCH"
    );
    const embedded = applyCommand([{ ...file, patch: lead + "SOLIR_PATCH\nSOLIR_PATCH_1\n" }]);
    expect(embedded.endsWith("\nSOLIR_PATCH_2")).toBe(true);
    for (const suffix of [
      "... (truncated)",
      "Binary files a/app.ts and b/app.ts differ\n",
      "GIT binary patch\n",
    ]) {
      const partial = { ...file, patch: file.patch + suffix };
      expect(applyCommand([file, partial])).toBe("");
      expect(hunkPatches(partial).size).toBe(0);
    }
    expect(applyCommand([])).toBe("");
    expect(applyCommand([{ ...file, patch: "" }])).toBe("");
  });

  it("bounds the working set without changing focus on the selected file", () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ ...file, path: "dir/" + i + ".ts" }));
    expect(reviewWindow(many)).toMatchObject({ large: true, visible: [many[0]] });
    expect(reviewWindow(many, many[99]!.path).visible).toEqual([many[99]]);
    expect(reviewWindow(many.slice(0, 13)).compact).toBe(true);
    expect(reviewWindow(many.slice(0, 2)).compact).toBe(false);
  });
});

describe("lazy unchanged lines", () => {
  const before = Array.from({ length: 40 }, (_, i) => " before " + i);
  const between = Array.from({ length: 23 }, (_, i) => " middle " + i);
  const change = ["-original", "+saved", " a", " b", " c"];
  const after = [" final", " end", "\\ No newline at end of file"];
  const patch = [
    lead.trimEnd(),
    "@@ -41 +41 @@",
    "-old",
    "+new",
    "@@ -65,4 +65,4 @@",
    ...change,
    "",
  ].join("\n");
  const all = [
    lead.trimEnd(),
    "@@ -1,70 +1,70 @@",
    ...before,
    "-old",
    "+new",
    ...between,
    ...change,
    ...after,
    "",
  ].join("\n");
  const context = {
    status: "ready" as const,
    id: "one",
    patch: all,
    gap: 0,
    direction: "up" as const,
    edges: new Map([
      [0, { up: 20, down: 0 }],
      [1, { up: 0, down: 20 }],
    ]),
  };
  it("loads twenty at a time and reveals small remaining gaps without shifting the original hunks", () => {
    const visible = reviewLines(file.path, patch, false, context);
    expect(visible.filter((row) => row.gap).map((row) => row.gap)).toEqual([
      { index: 0, position: "first", count: 20 },
    ]);
    const code = visible.filter((row) => row.kind === "ctx");
    expect(code[0]).toMatchObject({ oldLine: 21, newLine: 21, text: " before 20" });
    expect(code.map((row) => row.text)).toEqual([
      ...before.slice(-20),
      ...between,
      " a",
      " b",
      " c",
      " final",
      " end",
    ]);
    expect(visible.at(-1)?.text).toBe("\\ No newline at end of file");
    const ids = visible.filter((row) => row.kind === "hunk").map((row) => row.id);
    expect(ids).toEqual([...hunkPatches({ ...file, patch }).keys()]);
    const overlay = new Map([[file.path, context]]);
    expect(
      matchReview(
        [{ ...file, patch }],
        { query: "middle", regex: false, sensitive: false, whole: false },
        false,
        overlay
      ).hits.length
    ).toBe(23);
  });
  it("does not splice a new revision or an overlooked change into an older diff", () => {
    const stale = [
      all.replace("0123", "3456"),
      all.replace("+saved", "+other"),
      all.replace(" before 2", "+added"),
      all.replace(" final", "-final"),
    ];
    for (const other of stale) {
      const visible = reviewLines(file.path, patch, false, { ...context, patch: other });
      expect(visible.some((row) => row.id.includes(":context:"))).toBe(false);
      expect(visible.filter((row) => row.gap).map((row) => row.gap?.state)).toEqual([
        "stale",
        "stale",
        "stale",
      ]);
    }
  });
  it("attaches failed reads only to the separator which requested them", () => {
    const failed = { ...context, status: "failed" as const, gap: 1, patch: "" };
    const visible = reviewLines(file.path, patch, false, failed);
    expect(visible.filter((row) => row.gap).map((row) => row.gap?.state)).toEqual([
      undefined,
      "failed",
      undefined,
    ]);
  });
});
