import assert from "node:assert/strict";
import test from "node:test";
import {
  findAllElements,
  findControlAfterText,
  findElement,
  normalizeElements,
  pollSnapshot,
  requireElement,
} from "./cua-ax-helpers.mjs";

test("normalizeElements parses structured elements array", () => {
  const items = normalizeElements({
    elements: [
      { element_index: 3, role: "AXButton", label: "Settings", value: "", enabled: true },
      {
        element_index: 7,
        role: "AXTextField",
        label: "Folder Path",
        value: "/tmp",
        enabled: false,
      },
      { element_index: -1, role: "AXGroup", label: "Ignored" },
    ],
  });
  assert.deepEqual(items, [
    { row: 3, role: "AXButton", label: "Settings", value: "", enabled: true },
    { row: 7, role: "AXTextField", label: "Folder Path", value: "/tmp", enabled: false },
  ]);
});

test("normalizeElements falls back to compact markdown rows", () => {
  const items = normalizeElements({
    tree_markdown: [
      '[0] AXWindow "Solir"',
      '  [4] AXButton "New Chat"',
      '  [9] AXTextField "Folder Path" value="/repo" disabled',
    ].join("\n"),
  });
  assert.deepEqual(items, [
    { row: 0, role: "AXWindow", label: "Solir", value: "", enabled: true },
    { row: 4, role: "AXButton", label: "New Chat", value: "", enabled: true },
    { row: 9, role: "AXTextField", label: "Folder Path", value: "/repo", enabled: false },
  ]);
});

test("findElement and requireElement match role, text, regex, and enabled state", () => {
  const items = [
    { row: 1, role: "AXButton", label: "Save", value: "", enabled: false },
    { row: 2, role: "AXButton", label: "Settings", value: "", enabled: true },
    { row: 5, role: "AXTextField", label: "Folder Path", value: "/tmp/demo", enabled: true },
  ];
  assert.equal(findElement(items, { role: "AXButton", text: "save" }), null);
  assert.equal(findElement(items, { role: "AXButton", text: "save", enabled: false })?.row, 1);
  assert.equal(
    requireElement(items, { role: ["AXTextField", "AXComboBox"], text: /\/tmp\/demo/ }, "path").row,
    5
  );
  assert.equal(requireElement(items, { role: "AXButton", text: /^Settings$/i }, "exact").row, 2);
  assert.throws(
    () => requireElement(items, { role: "AXButton", text: "Missing" }, "missing button"),
    /Missing accessibility element: missing button/
  );
});

test("pollSnapshot returns on match and throws after bounded attempts", async () => {
  let count = 0;
  const win = {
    snapshot() {
      count += 1;
      if (count >= 2) {
        return { elements: [{ element_index: 1, role: "AXButton", label: "Plugins" }] };
      }
      return { elements: [] };
    },
  };
  const found = await pollSnapshot(win, (_, els) => findElement(els, { text: "Plugins" }), {
    attempts: 4,
    intervalMs: 1,
  });
  assert.equal(found.result.row, 1);
  assert.equal(count, 2);

  await assert.rejects(
    pollSnapshot(win, () => null, { attempts: 2, intervalMs: 1, label: "never ready" }),
    /never ready/
  );
});

test("findAllElements returns all matching rows in order", () => {
  const items = [
    { row: 1, role: "AXButton", label: "sample-repo", value: "", enabled: true },
    { row: 2, role: "AXButton", label: "Settings", value: "", enabled: true },
    { row: 3, role: "AXButton", label: "sample-repo", value: "", enabled: true },
    { row: 4, role: "AXButton", label: "sample-repo", value: "", enabled: false },
  ];
  const matches = findAllElements(items, { role: "AXButton", text: "sample-repo" });
  assert.deepEqual(
    matches.map((item) => item.row),
    [1, 3]
  );
});

test("findControlAfterText returns next enabled matching control after heading", () => {
  const items = [
    { row: 1, role: "AXCheckBox", label: "Other", value: "0", enabled: true },
    { row: 2, role: "AXStaticText", label: "Desktop Control", value: "", enabled: true },
    { row: 3, role: "AXStaticText", label: "Off", value: "", enabled: true },
    { row: 4, role: "AXCheckBox", label: "", value: "0", enabled: false },
    { row: 5, role: "AXCheckBox", label: "", value: "0", enabled: true },
  ];
  assert.equal(findControlAfterText(items, "Desktop Control")?.row, 5);
  assert.equal(findControlAfterText(items, "Missing"), null);
});
