import { expect, it } from "vite-plus/test";
import { parseUnifiedPatch } from "../primitives/diffPatch";

it("does not consume line numbers for no-newline markers", () => {
  const patch = [
    "@@ -7,2 +7,3 @@",
    " unchanged",
    "-old",
    "\\ No newline at end of file",
    "+replacement",
    "+extra",
  ].join("\n");

  expect(parseUnifiedPatch("example.txt", patch)).toMatchObject([
    { kind: "hunk", oldLine: null, newLine: null },
    { kind: "ctx", oldLine: 7, newLine: 7 },
    { kind: "del", oldLine: 8, newLine: null },
    { kind: "meta", oldLine: null, newLine: null, text: "\\ No newline at end of file" },
    { kind: "add", oldLine: null, newLine: 8 },
    { kind: "add", oldLine: null, newLine: 9 },
  ]);
});

it("preserves header-like content and line numbers across CRLF hunks", () => {
  const patch = [
    "--- a/example.txt",
    "+++ b/example.txt",
    "@@ -3,2 +4,2 @@",
    "--- removed content",
    "+++ added content",
    " unchanged",
    "@@ -12,2 +15,2 @@",
    " unchanged again",
    "--- more removed content",
    "\\ No newline at end of file",
    "+++ more added content",
    "",
  ].join("\r\n");

  expect(parseUnifiedPatch("example.txt", patch)).toMatchObject([
    { kind: "meta", oldLine: null, newLine: null, text: "--- a/example.txt" },
    { kind: "meta", oldLine: null, newLine: null, text: "+++ b/example.txt" },
    { kind: "hunk", oldLine: null, newLine: null, text: "@@ -3,2 +4,2 @@" },
    { kind: "del", oldLine: 3, newLine: null, text: "--- removed content" },
    { kind: "add", oldLine: null, newLine: 4, text: "+++ added content" },
    { kind: "ctx", oldLine: 4, newLine: 5, text: " unchanged" },
    { kind: "hunk", oldLine: null, newLine: null, text: "@@ -12,2 +15,2 @@" },
    { kind: "ctx", oldLine: 12, newLine: 15, text: " unchanged again" },
    { kind: "del", oldLine: 13, newLine: null, text: "--- more removed content" },
    { kind: "meta", oldLine: null, newLine: null, text: "\\ No newline at end of file" },
    { kind: "add", oldLine: null, newLine: 16, text: "+++ more added content" },
  ]);
});

it("ignores blank patches without creating phantom context lines", () => {
  expect(parseUnifiedPatch("example.txt", "")).toEqual([]);
  expect(parseUnifiedPatch("example.txt", "\n")).toEqual([]);
  expect(parseUnifiedPatch("example.txt", " \t\r\n ")).toEqual([]);
});
