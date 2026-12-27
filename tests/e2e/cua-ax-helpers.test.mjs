import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  findAllElements,
  findControlAfterText,
  findElement,
  normalizeElements,
  pollSnapshot,
  requireElement,
  takeShot,
  waitPress,
} from "./cua-ax-helpers.mjs";
import { claudeDetected, collectMissingCliNames } from "./cua-journeys-core.mjs";
import { checkSocketMode, sessionHome } from "./cua-runtime-checks.mjs";

function scratchDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "solir-cua-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the sidecar stays in run even with the longest group name and an expanded tmp root", () => {
  const root = "/private/tmp/solir-qa.12345678/solir-qa-123456";
  assert.equal(sessionHome(root, "navigation"), join(root, "navigation"));
  const long = "/var/folders/" + "a".repeat(35) + "/solir-qa-123456";
  assert.throws(() => sessionHome(long, "navigation"), /sidecar socket/);
  assert.throws(() => sessionHome(root + "é".repeat(5), "navigation"), /sidecar socket/);
});

test("a regular file with socket permissions is not a live sidecar socket", (t) => {
  const home = scratchDir(t);
  mkdirSync(join(home, "run"));
  writeFileSync(join(home, "run", "solird.sock"), "", { mode: 0o600 });
  assert.throws(() => checkSocketMode(home), /owned Unix socket/);
});

test("navigation waits through an empty view and presses exactly once", async () => {
  const presses = [];
  const frames = [
    [{ element_index: 5, role: "AXButton", label: "Agents" }],
    [],
    [{ element_index: 2, role: "AXButton", label: "New Agent" }],
  ];
  const win = {
    snapshot: () => ({ elements: frames.shift() }),
    press: (row) => presses.push(row),
  };
  const ready = await waitPress({ win }, { text: "Agents" }, "Agents", (els) =>
    findElement(els, { text: "New Agent" })
  );
  assert.deepEqual(presses, [5]);
  assert.equal(ready.result.row, 2);
  assert.equal(frames.length, 0);
});

test("a refused press stops before polling or retrying the action", async () => {
  let snapshots = 0;
  const win = {
    snapshot() {
      snapshots += 1;
      return { elements: [{ element_index: 0, role: "AXButton", label: "Agents" }] };
    },
    press() {
      throw new Error("Background action refused");
    },
  };
  await assert.rejects(
    waitPress({ win }, { text: "Agents" }, "Agents", () => true),
    /refused/
  );
  assert.equal(snapshots, 1);
});

test("missing and empty captures never enter the screenshot ledger", (t) => {
  const evidenceDir = scratchDir(t);
  const ctx = { evidenceDir, shots: [], win: { snapshot: () => ({ elements: [] }) } };
  assert.throws(() => takeShot(ctx, "absent"), /Missing screenshot/);
  ctx.win.snapshot = (path) => writeFileSync(path, "");
  assert.throws(() => takeShot(ctx, "empty"), /Missing screenshot/);
  assert.deepEqual(ctx.shots, []);
  ctx.win.snapshot = (path) => {
    writeFileSync(path, "fixture");
    return { elements: [] };
  };
  takeShot(ctx, "recorded");
  assert.deepEqual(ctx.shots, [join(evidenceDir, "recorded.png")]);
});

function staticText(label) {
  return { role: "AXStaticText", label, value: "" };
}

test("a different runtime's Installed label cannot satisfy Claude discovery", () => {
  const scan = { role: "AXButton", label: "Re-scan Local CLIs", value: "" };
  const els = [
    scan,
    staticText("Claude Code"),
    staticText("Not found"),
    staticText("OpenAI Codex"),
    staticText("Installed"),
  ];
  assert.equal(claudeDetected(els), false);
  assert.deepEqual(collectMissingCliNames(els), ["Claude Code"]);
  els[2] = staticText("Installed");
  assert.equal(claudeDetected(els), true);
  assert.deepEqual(collectMissingCliNames(els), []);
});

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

test("tab values carry selection, while explicit state wins and field contents stay out of reports", (t) => {
  const view = {
    elements: [
      { element_index: 0, role: "AXRadioButton", label: "Terminal", value: 1 },
      { element_index: 1, role: "AXTab", label: "Changes", value: 0 },
      { element_index: 2, role: "AXTab", label: "Files", value: 1, selected: false },
      { element_index: 3, role: "AXTextField", label: "Endpoint URL", value: "private-value" },
      {
        element_index: 4,
        role: "AXSecureTextField",
        label: "private-field",
        value: "private-value",
      },
    ],
  };
  const evidenceDir = scratchDir(t);
  const ctx = {
    evidenceDir,
    shots: [],
    win: {
      snapshot(path) {
        writeFileSync(path, "capture");
        return view;
      },
    },
  };
  const { elements } = takeShot(ctx, "verified");
  assert.deepEqual(
    elements.map((e) => e.selected),
    [true, false, false, undefined, undefined]
  );
  const evidence = readFileSync(join(evidenceDir, "verified.ax.json"), "utf8");
  assert.doesNotMatch(evidence, /private-/);
  assert.equal(JSON.parse(evidence)[0].selected, true);
});
