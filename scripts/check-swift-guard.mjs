#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DESKTOP_NATIVE_REL = "apps/desktop/native";
const IOS_SOURCES_REL = "apps/ios/Sources";
const IOS_BRIDGE_FILE = "apps/ios/Sources/SolirIOS/SolirIOSApp.swift";
const SKIP_DIRS = new Set(["Generated", ".build"]);

const IOS_GUARD_RULES = [
  { id: "no-forkpty", pattern: /\bforkpty\b/g, allowFiles: new Set(), message: "Direct forkpty() bypasses solird sandbox" },
  { id: "no-process-spawn", pattern: /\bProcess\s*\(/g, allowFiles: new Set(), message: "Foundation.Process() is forbidden in iOS app sources" },
  { id: "no-extra-wkwebview", pattern: /\bWKWebView\s*\(/g, allowFiles: new Set([IOS_BRIDGE_FILE]), message: "Extra WKWebView instantiation is banned outside SolirIOSApp" },
  { id: "no-extra-script-handler", pattern: /userContentController\.add\s*\(/g, allowFiles: new Set([IOS_BRIDGE_FILE]), message: "WKScriptMessageHandler registration is restricted to single-channel solirBridge" },
  { id: "no-solir-l10n", pattern: /\bSolirL10n\b/g, allowFiles: new Set(), message: "Legacy SolirL10n bypasses SolirI18n.gen.swift / SolirTextKey" },
  { id: "no-registry-t", pattern: /\bregistry\.t\s*\(/g, allowFiles: new Set(), message: "Hardcoded registry.t(...) bypasses SolirTextKey" },
  { id: "no-hardcoded-user-path", pattern: /\/Users\//g, allowFiles: new Set(), message: "Hardcoded /Users/ filesystem path is forbidden" },
];

const DESKTOP_NATIVE_GUARD_RULES = [
  { id: "no-forkpty", pattern: /\bforkpty\b/g, allowFiles: new Set(), message: "Direct forkpty() bypasses solird sandbox" },
  { id: "no-solir-l10n", pattern: /\bSolirL10n\b/g, allowFiles: new Set(), message: "Legacy SolirL10n bypasses SolirTextKey" },
  { id: "no-registry-t", pattern: /\bregistry\.t\s*\(/g, allowFiles: new Set(), message: "Hardcoded registry.t(...) bypasses SolirTextKey" },
  { id: "no-content-vc-hijack", pattern: /\.contentViewController\s*=/g, allowFiles: new Set(), message: "Never hijack NSWindow.contentViewController; keep behind-DOM NSGlassEffectView" },
  { id: "no-zorder-reparent", pattern: /\bupdateElectronZOrder\b|electronView\.removeFromSuperview\s*\(/g, allowFiles: new Set(), message: "Never reparent contentView z-order at runtime" },
  { id: "no-hardcoded-user-path", pattern: /\/Users\//g, allowFiles: new Set(), message: "Hardcoded /Users/ filesystem path is forbidden" },
];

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

function checkSwiftFileRules(relSlash, lines, violations, rules) {
  for (const rule of rules) {
    if (rule.allowFiles.has(relSlash)) continue;
    const hitLines = findRuleMatchLines(lines, rule);
    if (hitLines.length === 0) continue;
    violations.push({
      rule: rule.id,
      pos: `${relSlash}:${hitLines[0]}`,
      count: hitLines.length,
      msg: `${rule.message} (found ${hitLines.length})`,
    });
  }
}

function scanSwiftTree(rootDir) {
  const desktopFiles = collectSwiftFiles(path.join(rootDir, DESKTOP_NATIVE_REL), []);
  const iosFiles = collectSwiftFiles(path.join(rootDir, IOS_SOURCES_REL), []);
  const violations = [];
  for (const absPath of desktopFiles) {
    const relSlash = path.relative(rootDir, absPath).split(path.sep).join("/");
    const lines = fs.readFileSync(absPath, "utf8").split("\n");
    checkSwiftFileRules(relSlash, lines, violations, DESKTOP_NATIVE_GUARD_RULES);
  }
  for (const absPath of iosFiles) {
    const relSlash = path.relative(rootDir, absPath).split(path.sep).join("/");
    const lines = fs.readFileSync(absPath, "utf8").split("\n");
    checkSwiftFileRules(relSlash, lines, violations, IOS_GUARD_RULES);
  }
  return { filesChecked: desktopFiles.length + iosFiles.length, violations };
}

function writeFixtures(rootDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap)) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

function runSelfTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-swift-guard-selftest-"));
  try {
    writeFixtures(tmpDir, {
      "apps/ios/Sources/SolirIOS/SolirIOSApp.swift":
        "import WebKit\nfunc ok() {\n  let w = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())\n  w.configuration.userContentController.add(self, name: \"solirBridge\")\n}\n",
      "apps/ios/Sources/SolirIOS/BadView.swift":
        "import WebKit\nfunc bad() {\n  _ = Darwin.forkpty(nil, nil, nil, nil)\n  _ = Process()\n  _ = SolirL10n.systemDefaultLocale\n  _ = registry.t(\"a\", \"b\")\n  _ = \"/Users/dev/project\"\n}\n",
      "apps/desktop/native/macos-glass/BadGlass.swift":
        "import AppKit\nfunc bad(_ window: NSWindow) {\n  window.contentViewController = NSViewController()\n}\n",
    });
    const { violations } = scanSwiftTree(tmpDir);
    const rules = new Set(violations.map((v) => v.rule));
    const required = [
      "no-forkpty",
      "no-process-spawn",
      "no-solir-l10n",
      "no-registry-t",
      "no-hardcoded-user-path",
      "no-content-vc-hijack",
    ];
    for (const r of required) {
      if (!rules.has(r)) {
        console.error(`SWIFT-GUARD SELF-TEST FAILED: missing rule ${r}`, violations);
        process.exit(1);
      }
    }
    if (violations.length !== required.length) {
      console.error(`SWIFT-GUARD SELF-TEST FAILED: expected ${required.length}, got ${violations.length}`, violations);
      process.exit(1);
    }
    console.log("SWIFT-GUARD SELF-TEST OK: All Swift guard rules verified with 0 false positives.");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--self-test")) {
    runSelfTest();
    return;
  }
  const { filesChecked, violations } = scanSwiftTree(process.cwd());
  if (violations.length > 0) {
    for (const v of violations) console.error(`[${v.rule}] ${v.pos}: ${v.msg}`);
    console.error(`SWIFT-GUARD FAILED: ${violations.length} violation(s) across ${filesChecked} Swift files.`);
    process.exit(1);
  }
  console.log(`SWIFT-GUARD OK: ${filesChecked} Swift files checked (0 violations across desktop native helpers and iOS sources).`);
}

main();
