#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MACOS_SOURCES_REL = "apps/macos/Sources";
const ELECTRON_NATIVE_REL = "apps/electron/native";
const BRIDGE_CANVAS_FILE = "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift";
const SIDECAR_MANAGER_FILE = "apps/macos/Sources/SolirMacOS/SolirdSidecarManager.swift";
const COMPUTER_USE_MANAGER_FILE = "apps/macos/Sources/SolirMacOS/SolirComputerUseManager.swift";
const SKIP_DIRS = new Set(["Generated", ".build"]);

const SWIFT_GUARD_RULES = [
  { id: "no-forkpty", pattern: /\bforkpty\b/g, allowFiles: new Set(), message: "Direct forkpty() bypasses solird sandbox and Clef PTY_CHUNK (0x31)" },
  { id: "no-process-spawn", pattern: /\bProcess\s*\(/g, allowFiles: new Set([SIDECAR_MANAGER_FILE, COMPUTER_USE_MANAGER_FILE]), message: "Foundation.Process() is restricted to L0 sidecar/computer-use managers" },
  { id: "no-nsopenpanel", pattern: /\bNSOpenPanel\b/g, allowFiles: new Set([BRIDGE_CANVAS_FILE]), message: "NSOpenPanel is restricted to L0 SolirDetailWebCanvas desktop.file bridge" },
  { id: "no-nsworkspace-open", pattern: /NSWorkspace\.shared\.open\b/g, allowFiles: new Set([BRIDGE_CANVAS_FILE, COMPUTER_USE_MANAGER_FILE]), message: "NSWorkspace.shared.open is restricted to L0 bridge / TCC permission handlers" },
  { id: "no-nspasteboard", pattern: /\bNSPasteboard\b/g, allowFiles: new Set([BRIDGE_CANVAS_FILE]), message: "NSPasteboard is restricted to L0 SolirDetailWebCanvas hostUI.copyToClipboard bridge" },
  { id: "no-extra-wkwebview", pattern: /\bWKWebView\s*\(/g, allowFiles: new Set([BRIDGE_CANVAS_FILE]), message: "Extra WKWebView instantiation is banned outside SolirDetailWebCanvas" },
  { id: "no-extra-script-handler", pattern: /userContentController\.add\s*\(/g, allowFiles: new Set([BRIDGE_CANVAS_FILE]), message: "WKScriptMessageHandler registration is restricted to single-channel solirBridge" },
  { id: "no-solir-l10n", pattern: /\bSolirL10n\b/g, allowFiles: new Set(), message: "Legacy SolirL10n bypasses verified SolirI18n.gen.swift / SolirTextKey OTA pipeline" },
  { id: "no-registry-t", pattern: /\bregistry\.t\s*\(/g, allowFiles: new Set(), message: "Hardcoded bilingual registry.t(...) bypasses SolirTextKey / packages/i18n" },
  { id: "no-hardcoded-user-path", pattern: /\/Users\//g, allowFiles: new Set(), forbidRatchet: true, message: "Hardcoded /Users/ developer filesystem path is strictly forbidden in shipping Swift sources" },
];

const ELECTRON_NATIVE_GUARD_RULES = [
  { id: "no-electron-content-vc-hijack", pattern: /\.contentViewController\s*=/g, allowFiles: new Set(), forbidRatchet: true, message: "Never hijack Electron NSWindow.contentViewController; keep behind-DOM NSGlassEffectView under BridgedContentView" },
  { id: "no-electron-zorder-reparent", pattern: /\bupdateElectronZOrder\b|electronView\.removeFromSuperview\s*\(/g, allowFiles: new Set(), forbidRatchet: true, message: "Never reparent or flip Electron contentView z-order at runtime; surface stacking must remain monotonic" },
  { id: "no-hardcoded-user-path", pattern: /\/Users\//g, allowFiles: new Set(), forbidRatchet: true, message: "Hardcoded /Users/ developer filesystem path is strictly forbidden in shipping Swift sources" },
];

const STAGE2_LEGACY_DELETION_RATCHET = {
  "apps/macos/Sources/SolirMacOS/SolirAnimatedEffortSlider.swift": { "no-solir-l10n": 3 },
  "apps/macos/Sources/SolirMacOS/SolirDockedWorkbenchPane.swift": { "no-nspasteboard": 2, "no-registry-t": 81 },
  "apps/macos/Sources/SolirMacOS/SolirEmbeddedBrowserPane.swift": { "no-nsworkspace-open": 1, "no-extra-wkwebview": 1 },
  "apps/macos/Sources/SolirMacOS/SolirLocalization.swift": { "no-solir-l10n": 1 },
  "apps/macos/Sources/SolirMacOS/SolirNativeComponentRegistry.swift": { "no-solir-l10n": 1 },
  "apps/macos/Sources/SolirMacOS/SolirNativeComposerDock.swift": { "no-nsopenpanel": 1, "no-nsworkspace-open": 1, "no-solir-l10n": 2, "no-registry-t": 28 },
  "apps/macos/Sources/SolirMacOS/SolirSlashPickerView.swift": { "no-registry-t": 5 },
  "apps/macos/Sources/SolirMacOS/SolirSystemTerminalPane.swift": { "no-process-spawn": 1, "no-nspasteboard": 5 },
  "apps/macos/Sources/SolirMacOS/SolirTerminalEmulator.swift": { "no-forkpty": 1 },
  "apps/macos/Sources/SolirMacOS/SolirWorkbenchQuickMenu.swift": { "no-registry-t": 11 },
};

function collectSwiftFiles(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      collectSwiftFiles(path.join(dir, entry.name), out);
      continue;
    }
    if (!entry.isDirectory() && entry.name.endsWith(".swift")) out.push(path.join(dir, entry.name));
  }
  return out;
}

function findRuleMatchLines(lines, rule) {
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trimStart().startsWith("//")) continue;
    const matches = line.match(rule.pattern);
    if (!matches) continue;
    for (let j = 0; j < matches.length; j += 1) hits.push(i + 1);
  }
  return hits;
}

function getRatchetLimit(relSlash, rule, ratchetMap) {
  if (rule.forbidRatchet || !ratchetMap) return 0;
  const perFile = ratchetMap[relSlash];
  if (!perFile) return 0;
  const limit = perFile[rule.id];
  if (typeof limit === "number") return limit;
  return 0;
}

function checkSwiftFileRules(relSlash, lines, ratchetMap, violations, rules = SWIFT_GUARD_RULES) {
  for (const rule of rules) {
    if (rule.allowFiles.has(relSlash)) continue;
    const hitLines = findRuleMatchLines(lines, rule);
    const maxAllowed = getRatchetLimit(relSlash, rule, ratchetMap);
    if (hitLines.length <= maxAllowed) continue;
    violations.push({
      rule: rule.id,
      pos: `${relSlash}:${hitLines[0]}`,
      count: hitLines.length,
      maxAllowed,
      msg: `${rule.message} (found ${hitLines.length}, max allowed ${maxAllowed}; Stage 2 must delete legacy panes and remove STAGE2_LEGACY_DELETION_RATCHET)`,
    });
  }
}

function scanSwiftTree(rootDir, ratchetMap) {
  const macosFiles = collectSwiftFiles(path.join(rootDir, MACOS_SOURCES_REL), []);
  const electronFiles = collectSwiftFiles(path.join(rootDir, ELECTRON_NATIVE_REL), []);
  const violations = [];
  for (const absPath of macosFiles) {
    const relSlash = path.relative(rootDir, absPath).split(path.sep).join("/");
    const lines = fs.readFileSync(absPath, "utf8").split("\n");
    checkSwiftFileRules(relSlash, lines, ratchetMap, violations, SWIFT_GUARD_RULES);
  }
  for (const absPath of electronFiles) {
    const relSlash = path.relative(rootDir, absPath).split(path.sep).join("/");
    const lines = fs.readFileSync(absPath, "utf8").split("\n");
    checkSwiftFileRules(relSlash, lines, null, violations, ELECTRON_NATIVE_GUARD_RULES);
  }
  return { filesChecked: macosFiles.length + electronFiles.length, violations };
}

function writeFixtures(rootDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap)) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

function buildSelfTestFixtures() {
  return {
    "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift":
      "import AppKit\nimport WebKit\nfunc okBridge() {\n  _ = NSOpenPanel()\n  NSWorkspace.shared.open(URL(fileURLWithPath: \"/tmp\"))\n  NSPasteboard.general.clearContents()\n  let w = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())\n  w.configuration.userContentController.add(self, name: \"solirBridge\")\n}\n",
    "apps/macos/Sources/SolirMacOS/SolirdSidecarManager.swift":
      "import Foundation\nfunc okSidecar() { _ = Process() }\n",
    "apps/macos/Sources/SolirMacOS/SolirComputerUseManager.swift":
      "import AppKit\nimport Foundation\nfunc okCua() {\n  _ = Process()\n  NSWorkspace.shared.open(URL(string: \"x-apple.systempreferences:\")!)\n}\n",
    "apps/macos/Sources/SolirMacOS/SolirTerminalEmulator.swift":
      "import Darwin\nfunc legacyRatchetOk() { _ = Darwin.forkpty(nil, nil, nil, nil) }\n",
    "apps/macos/Sources/SolirMacOS/SolirBadPane.swift":
      "import AppKit\nimport WebKit\nfunc badAll() {\n  _ = Darwin.forkpty(nil, nil, nil, nil)\n  _ = Process()\n  _ = NSOpenPanel()\n  NSWorkspace.shared.open(URL(fileURLWithPath: \"/tmp\"))\n  NSPasteboard.general.clearContents()\n  let w = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())\n  w.configuration.userContentController.add(self, name: \"extra\")\n  _ = SolirL10n.systemDefaultLocale\n  _ = registry.t(\"a\", \"b\")\n  _ = \"/Users/dev/project\"\n}\n",
    "apps/macos/Sources/SolirMacOS/SolirSlashPickerView.swift":
      "func overflowRatchet() {\n  _ = registry.t(\"1\", \"1\")\n  _ = registry.t(\"2\", \"2\")\n  _ = registry.t(\"3\", \"3\")\n  _ = registry.t(\"4\", \"4\")\n  _ = registry.t(\"5\", \"5\")\n  _ = registry.t(\"6\", \"6\")\n}\n",
    "apps/electron/native/solir-macos-chrome/BadElectronBridge.swift":
      "import AppKit\nfunc hijack(_ window: NSWindow, _ electronView: NSView) {\n  window.contentViewController = NSViewController()\n  electronView.removeFromSuperview()\n}\n",
  };
}

function assertExpectedCounts(violations, expected) {
  const counts = {};
  for (const v of violations) counts[v.rule] = (counts[v.rule] || 0) + 1;
  let wantTotal = 0;
  for (const [ruleId, want] of Object.entries(expected)) {
    wantTotal += want;
    if ((counts[ruleId] || 0) === want) continue;
    console.error(`SWIFT-GUARD SELF-TEST FAILED: rule ${ruleId} got ${counts[ruleId] || 0}, want ${want}`, violations);
    process.exit(1);
  }
  if (violations.length !== wantTotal) {
    console.error(`SWIFT-GUARD SELF-TEST FAILED: expected ${wantTotal} violations, got ${violations.length}`, violations);
    process.exit(1);
  }
}

function runSelfTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-swift-guard-selftest-"));
  try {
    writeFixtures(tmpDir, buildSelfTestFixtures());
    const { violations } = scanSwiftTree(tmpDir, STAGE2_LEGACY_DELETION_RATCHET);
    assertExpectedCounts(violations, {
      "no-forkpty": 1,
      "no-process-spawn": 1,
      "no-nsopenpanel": 1,
      "no-nsworkspace-open": 1,
      "no-nspasteboard": 1,
      "no-extra-wkwebview": 1,
      "no-extra-script-handler": 1,
      "no-solir-l10n": 1,
      "no-registry-t": 2,
      "no-hardcoded-user-path": 1,
      "no-electron-content-vc-hijack": 1,
      "no-electron-zorder-reparent": 1,
    });

    const userPathDir = path.join(tmpDir, "user-path-check");
    writeFixtures(userPathDir, { "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift": "let p = \"/Users/alice/repo\"\n" });
    const res = scanSwiftTree(userPathDir, { "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift": { "no-hardcoded-user-path": 99 } });
    if (res.violations.length !== 1 || res.violations[0].rule !== "no-hardcoded-user-path") {
      console.error("SWIFT-GUARD SELF-TEST FAILED: /Users/ must never be ratchetable", res.violations);
      process.exit(1);
    }
    console.log("SWIFT-GUARD SELF-TEST OK: All 10 Swift guard rules, L0 allowlists, ratchet overflow, and 0-tolerance /Users/ checks passed with 0 false positives.");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function resolveRatchet(args) {
  if (args.has("--no-ratchet")) return null;
  return STAGE2_LEGACY_DELETION_RATCHET;
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--self-test")) {
    runSelfTest();
    return;
  }
  const { filesChecked, violations } = scanSwiftTree(process.cwd(), resolveRatchet(args));
  if (violations.length > 0) {
    for (const v of violations) console.error(`[${v.rule}] ${v.pos}: ${v.msg}`);
    console.error(`SWIFT-GUARD FAILED: ${violations.length} violation(s) across ${filesChecked} Swift files.`);
    process.exit(1);
  }
  console.log(`SWIFT-GUARD OK: ${filesChecked} Swift files checked (0 unauthorized forkpty/Process/NSOpenPanel/NSWorkspace/NSPasteboard/WKWebView/SolirL10n/registry.t, 0 /Users/ paths, Stage-2 ratchet within bounds).`);
}

main();
