import { expect, it } from "vite-plus/test";
import {
  completeEditable,
  completeFile,
  completeText,
  EMPTY_FILE,
  protectedFile,
  selectedFile,
} from "./types/fileDocument";

it("selects exactly the requested tab without opening a document or falling back to another tab", () => {
  const file = { ...EMPTY_FILE, path: "index.ts", content: "" };
  const documents = new Map([["tab", file]]);
  expect(selectedFile({ documents, activeWorkspaceTabId: "tab" })).toBe(file);
  expect(selectedFile({ documents, activeWorkspaceTabId: "other" })).toBe(EMPTY_FILE);
  expect(completeEditable(file)).toBe(true);
  expect(completeText(EMPTY_FILE)).toBe(false);
  expect([...documents.keys()]).toEqual(["tab"]);
});

it("keeps partial or redacted payloads out of editing and separates binary previews from text", () => {
  const binary = { ...EMPTY_FILE, isBinary: true, rawBytes: new Uint8Array([1]) };
  expect(completeFile(binary)).toBe(true);
  expect(completeText(binary)).toBe(false);
  expect(completeEditable(binary)).toBe(false);
  expect(completeFile({ ...binary, redacted: true })).toBe(false);
  expect(completeEditable({ ...EMPTY_FILE, content: "partial", truncated: true })).toBe(false);
});

it("protects empty drafts, pending saves and unsent notes only on the owning tab", () => {
  const documents = new Map([
    ["edited", { ...EMPTY_FILE, draft: "" }],
    ["writing", { ...EMPTY_FILE, saving: true }],
  ]);
  const toolViews = new Map([
    ["annotated", { fileNote: { text: "selection", comment: "keep" } }],
    ["blank", { fileNote: { text: "selection", comment: "   " } }],
  ]);
  for (const tab of ["edited", "writing", "annotated"])
    expect(protectedFile({ documents, toolViews }, tab)).toBe(true);
  expect(protectedFile({ documents, toolViews }, "blank")).toBe(false);
  expect(protectedFile({ documents, toolViews }, "other")).toBe(false);
});
