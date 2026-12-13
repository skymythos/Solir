#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const localesDir = path.join(root, "packages/i18n/locales");
const namespaces = ["native", "web", "codes", "im"];
const locales = ["en-US", "zh-CN"];
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;
const SWIFT_UI_LITERAL_RE = /(?:Text|Button|Label|Picker|TextField|\.help)\(\s*"([^"\n]+)"/g;
const ALLOWLIST_EXACT = new Set(["", "Solir", "⌘K", "Iroh P2P", "Solir · solird", "Diff", "Local", "solir-tray"]);
const SKIP_DIRS = new Set(["Generated", "generated", ".build", "target", "node_modules", "dist", "__tests__", "pb"]);

const STAGE2_SWIFT_UI_LITERAL_RATCHET = {
  "apps/macos/Sources/SolirMacOS/SolirDockedWorkbenchPane.swift": 4,
  "apps/macos/Sources/SolirMacOS/SolirEmbeddedBrowserPane.swift": 1,
  "apps/macos/Sources/SolirMacOS/SolirNativeComposerDock.swift": 1,
  "apps/macos/Sources/SolirMacOS/SolirSlashPickerView.swift": 1,
  "apps/macos/Sources/SolirMacOS/SolirSystemTerminalPane.swift": 2,
};

const STAGE2_SWIFT_HELPER_RATCHET = {
  "apps/macos/Sources/SolirMacOS/SolirAnimatedEffortSlider.swift": 3,
  "apps/macos/Sources/SolirMacOS/SolirDockedWorkbenchPane.swift": 81,
  "apps/macos/Sources/SolirMacOS/SolirEmbeddedBrowserPane.swift": 1,
  "apps/macos/Sources/SolirMacOS/SolirLocalization.swift": 3,
  "apps/macos/Sources/SolirMacOS/SolirNativeComponentRegistry.swift": 1,
  "apps/macos/Sources/SolirMacOS/SolirNativeComposerDock.swift": 30,
  "apps/macos/Sources/SolirMacOS/SolirSlashPickerView.swift": 5,
  "apps/macos/Sources/SolirMacOS/SolirSystemTerminalPane.swift": 1,
  "apps/macos/Sources/SolirMacOS/SolirWorkbenchQuickMenu.swift": 11,
};

const STAGE2_SWIFT_CJK_RATCHET = {
  "apps/macos/Sources/SolirMacOS/SolirAnimatedEffortSlider.swift": 4,
  "apps/macos/Sources/SolirMacOS/SolirBrandIcons.swift": 5,
  "apps/macos/Sources/SolirMacOS/SolirDockedWorkbenchPane.swift": 88,
  "apps/macos/Sources/SolirMacOS/SolirEmbeddedBrowserPane.swift": 17,
  "apps/macos/Sources/SolirMacOS/SolirLocalization.swift": 12,
  "apps/macos/Sources/SolirMacOS/SolirNativeComposerDock.swift": 30,
  "apps/macos/Sources/SolirMacOS/SolirSlashPickerView.swift": 5,
  "apps/macos/Sources/SolirMacOS/SolirSystemTerminalPane.swift": 7,
  "apps/macos/Sources/SolirMacOS/SolirWorkbenchQuickMenu.swift": 11,
};

const CJK_SCAN_SPECS = [
  { dir: "proto", exts: [".proto"], skipTests: false },
  { dir: "formal", exts: [".tla", ".lean"], skipTests: false },
  { dir: "scripts", exts: [".go", ".js", ".mjs", ".cjs", ".sh"], skipTests: false },
  { dir: "packages/protocol/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "packages/native-spec/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "packages/i18n/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "packages/stave/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "packages/ui-react/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "apps/canvas/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "apps/electron/src", exts: [".ts", ".tsx", ".js", ".mjs"], skipTests: true },
  { dir: "apps/electron/native", exts: [".swift", ".c", ".h"], skipTests: false },
  { dir: "apps/macos/Sources", exts: [".swift"], skipTests: false, ratchet: STAGE2_SWIFT_CJK_RATCHET },
  { dir: "apps/ios/Sources", exts: [".swift"], skipTests: false },
  { dir: "apps/android/app/src/main/java", exts: [".kt"], skipTests: false },
  { dir: "apps/desktop/src-tauri/src", exts: [".rs"], skipTests: true },
];

function extractPlaceholders(str) {
  return Array.from(str.matchAll(PLACEHOLDER_RE), (m) => m[1]).toSorted();
}

function isGeneratedName(name) {
  return name.includes("_gen.") || name.includes(".gen.") || name.includes("Gen.") || name.includes(".pb.") || name.endsWith("_pb.ts");
}

function isTestFileName(name) {
  return name.includes(".test.") || name.includes(".spec.") || name.endsWith("_test.go");
}

function collectFiles(dir, exts, skipTests, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      collectFiles(full, exts, skipTests, out);
      continue;
    }
    if (entry.isDirectory() || isGeneratedName(entry.name)) continue;
    if (skipTests && isTestFileName(entry.name)) continue;
    if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function readAllText(dir, ext) {
  return collectFiles(dir, [ext], false, []).map((f) => fs.readFileSync(f, "utf8")).join("\n");
}

function toCamel(key) {
  return key.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((p, i) => {
    if (i === 0) return p.toLowerCase();
    return p[0].toUpperCase() + p.slice(1);
  }).join("");
}

function toPascal(key) {
  const c = toCamel(key);
  return c[0].toUpperCase() + c.slice(1);
}

function toUpperSnake(key) {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase();
}

function skipBalanced(s, start, openCh, closeCh) {
  let depth = 1;
  let i = start;
  while (i < s.length && depth > 0) {
    if (s[i] === openCh) depth += 1;
    if (s[i] === closeCh) depth -= 1;
    i += 1;
  }
  return i - 1;
}

function stripInterpolations(s) {
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "\\" && s[i + 1] === "(") { i = skipBalanced(s, i + 2, "(", ")"); continue; }
    if (s[i] === "$" && s[i + 1] === "{") { i = skipBalanced(s, i + 2, "{", "}"); continue; }
    out += s[i];
  }
  return out.replace(/\\n/g, " ").trim();
}

function isTechnicalLiteral(s) {
  if (ALLOWLIST_EXACT.has(s)) return true;
  const raw = stripInterpolations(s);
  return raw.length === 0 || ALLOWLIST_EXACT.has(raw) || /^[\s0-9+\-.:/·()⌘⌃⌥⇧%]+$/.test(raw);
}

function validateLocaleFile(ctx, errors) {
  const locPath = path.join(localesDir, ctx.loc, `${ctx.ns}.json`);
  if (!fs.existsSync(locPath)) {
    errors.push(`[Gate 1] Missing locale file: ${ctx.loc}/${ctx.ns}.json`);
    return;
  }
  const locObj = JSON.parse(fs.readFileSync(locPath, "utf8"));
  for (const k of ctx.enKeys) {
    if (!(k in locObj)) { errors.push(`[Gate 1] Missing key "${k}" in ${ctx.loc}/${ctx.ns}.json`); continue; }
    if (typeof locObj[k] !== "string" || locObj[k].trim().length === 0) { errors.push(`[Gate 1] Empty value for key "${k}" in ${ctx.loc}/${ctx.ns}.json`); continue; }
    const expectedPh = extractPlaceholders(ctx.enObj[k]);
    const actualPh = extractPlaceholders(locObj[k]);
    if (expectedPh.join(",") !== actualPh.join(",")) {
      errors.push(`[Gate 1] Placeholder mismatch for "${k}" in ${ctx.loc}/${ctx.ns}.json: expected [${expectedPh.join(", ")}], got [${actualPh.join(", ")}]`);
    }
  }
  for (const k of Object.keys(locObj).toSorted()) {
    if (!(k in ctx.enObj)) errors.push(`[Gate 1] Orphan key "${k}" in ${ctx.loc}/${ctx.ns}.json (not in en-US)`);
  }
}

function runGate1(errors) {
  const enCatalogs = {};
  for (const ns of namespaces) {
    const enObj = JSON.parse(fs.readFileSync(path.join(localesDir, "en-US", `${ns}.json`), "utf8"));
    enCatalogs[ns] = enObj;
    const enKeys = Object.keys(enObj).toSorted();
    for (const loc of locales) validateLocaleFile({ loc, ns, enObj, enKeys }, errors);
  }
  return enCatalogs;
}

function checkGoImParity(imCatalog, errors) {
  const goImText = readAllText(path.join(root, "internal/im"), ".go");
  const goImRefs = new Set([
    ...Array.from(goImText.matchAll(/i18n\.T\([^,]+,\s*"([^"]+)"/g), (m) => m[1]),
    ...Array.from(goImText.matchAll(/(?:\b[a-zA-Z_][a-zA-Z0-9_]*|i18n\.ForLocale\([^)]*\))\.T\(\s*"([^"]+)"/g), (m) => m[1]),
  ]);
  for (const key of goImRefs) {
    if (!(key in imCatalog)) errors.push(`[Gate 2] Go internal/im references unknown im.json key: "${key}"`);
  }
  for (const key of Object.keys(imCatalog)) {
    if (!goImRefs.has(key)) errors.push(`[Gate 2] Dead im.json key never referenced in internal/im: "${key}"`);
  }
}

const RETIRED_LOCKED_NATIVE_KEYS = new Set([
  "nav.chat",
  "ade.chatModeHint",
  "ade.newProjectSession",
  "toolbar.layoutChat",
  "toolbar.layoutSplit",
  "toolbar.layoutFull",
  "inspector.openBrowser",
  "composer.attachDialogTitle",
  "composer.enginePopoverTooltip",
  "composer.stopTooltip",
  "composer.sendTooltip",
  "composer.localHost",
  "composer.noProject",
  "composer.switchProjectTooltip",
  "composer.switchProjectTitle",
  "composer.filterProjects",
  "composer.quickChatOption",
  "composer.addProjectOption",
  "composer.branchTitle",
  "composer.revealInFinder",
  "composer.telemetryTitle",
  "composer.runtimeModeLabel",
  "composer.runtimeLive",
  "composer.runtimeOffline",
  "composer.ephemeralConfigLabel",
  "composer.zeroIntrusionNote",
  "composer.sessionLocked",
  "composer.executionEngine",
  "composer.modelSection",
  "composer.effortDefault",
  "composer.effortAuto",
  "composer.effortMinimal",
  "composer.effortLow",
  "composer.effortMedium",
  "composer.effortHigh",
  "composer.effortMax",
  "composer.effortXhigh",
  "composer.effortResetTooltip",
  "composer.slashSkillsSection",
  "composer.slashMcpsSection",
  "quickMenu.overview",
  "quickMenu.review",
  "quickMenu.files",
  "quickMenu.terminal",
  "quickMenu.mcp",
  "quickMenu.browser",
  "quickMenu.sideChat",
  "quickMenu.approvals",
  "quickMenu.plugins",
  "quickMenu.threads",
  "quickMenu.pendingApprovals",
]);

function isNativeKeyConsumed(key, corpora) {
  if (RETIRED_LOCKED_NATIVE_KEYS.has(key)) return true;
  const baseKey = key.replace(/_(one|other)$/, "");
  if (corpora.swift.includes(`.${toCamel(key)}`)) return true;
  if (corpora.kotlin.includes(`SolirTextKey.${toUpperSnake(key)}`)) return true;
  if (corpora.rust.includes(`SolirTextKey::${toPascal(key)}`)) return true;
  return [`"${key}"`, `"native:${key}"`, `"${baseKey}"`, `"native:${baseKey}"`].some((tok) => corpora.react.includes(tok));
}

function runGate2(enCatalogs, errors) {
  checkGoImParity(enCatalogs.im, errors);
  const corpora = {
    swift:
      readAllText(path.join(root, "apps/macos/Sources/SolirMacOS"), ".swift") +
      "\n" +
      readAllText(path.join(root, "apps/ios/Sources/SolirIOS"), ".swift") +
      "\n" +
      readAllText(path.join(root, "apps/electron/native"), ".swift"),
    kotlin: readAllText(path.join(root, "apps/android/app/src/main/java/ai/solir/app"), ".kt"),
    rust: readAllText(path.join(root, "apps/desktop/src-tauri/src"), ".rs"),
    react: readAllText(path.join(root, "packages/ui-react/src/components"), ".tsx"),
  };
  for (const key of Object.keys(enCatalogs.native)) {
    if (!isNativeKeyConsumed(key, corpora)) errors.push(`[Gate 2] Dead native.json key never referenced across any surface: "${key}"`);
  }
}

function countSwiftAdHocHelpers(relSlash, content) {
  const code = content.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
  let total = (code.match(/\bSolirL10n\b/g) || []).length + (code.match(/\bregistry\.t\s*\(/g) || []).length;
  if (!relSlash.endsWith("/SolirI18nStore.swift")) total += (code.match(/\bfunc\s+t\s*\(/g) || []).length;
  return total;
}

function checkSwiftI18nFile(rel, content, errors) {
  const hits = Array.from(content.matchAll(SWIFT_UI_LITERAL_RE), (m) => m[1]).filter((s) => !isTechnicalLiteral(s));
  const maxLiterals = STAGE2_SWIFT_UI_LITERAL_RATCHET[rel] || 0;
  if (hits.length > maxLiterals) {
    errors.push(`[Gate 3] Hardcoded Swift UI string(s) in ${rel} (found ${hits.length}, max allowed ${maxLiterals}): ${hits.slice(0, 3).map((s) => `"${s}"`).join(", ")}`);
  }
  const helperCount = countSwiftAdHocHelpers(rel, content);
  const maxHelpers = STAGE2_SWIFT_HELPER_RATCHET[rel] || 0;
  if (helperCount > maxHelpers) {
    errors.push(`[Gate 3] Ad-hoc Swift i18n helper (SolirL10n/registry.t/func t) in ${rel} (found ${helperCount}, max allowed ${maxHelpers}); use SolirI18nStore / SolirTextKey`);
  }
}

function checkNativeFileRegex(item, errors) {
  const full = path.join(root, item.rel);
  if (!fs.existsSync(full)) return;
  const content = fs.readFileSync(full, "utf8");
  for (const m of content.matchAll(item.re)) {
    if (!isTechnicalLiteral(m[1])) errors.push(`[Gate 3] Hardcoded native UI string in ${item.rel}: "${m[1]}"`);
  }
}

function runGate3(errors) {
  for (const absPath of collectFiles(path.join(root, "apps/macos/Sources"), [".swift"], false, [])) {
    const rel = path.relative(root, absPath).split(path.sep).join("/");
    checkSwiftI18nFile(rel, fs.readFileSync(absPath, "utf8"), errors);
  }
  for (const absPath of collectFiles(path.join(root, "apps/electron/native"), [".swift"], false, [])) {
    const rel = path.relative(root, absPath).split(path.sep).join("/");
    checkSwiftI18nFile(rel, fs.readFileSync(absPath, "utf8"), errors);
  }
  const otherNativeFiles = [
    { rel: "apps/ios/Sources/SolirIOS/SolirIOSApp.swift", re: /(?:Text|Button|Label)\(\s*"([^"\n]+)"/g },
    { rel: "apps/android/app/src/main/java/ai/solir/app/MainActivity.kt", re: /Text\(\s*(?:text\s*=\s*)?"([^"\n]+)"/g },
    { rel: "apps/desktop/src-tauri/src/lib.rs", re: /MenuItem::with_id\([^,]+,\s*"[^"]+",\s*"([^"\n]+)"/g },
  ];
  for (const item of otherNativeFiles) checkNativeFileRegex(item, errors);
}

function checkFileZeroCJK(absPath, ratchet, errors) {
  const rel = path.relative(root, absPath).split(path.sep).join("/");
  let content = fs.readFileSync(absPath, "utf8");
  if (rel.endsWith(".rs")) {
    const idx = content.indexOf("#[cfg(test)]");
    if (idx >= 0) content = content.slice(0, idx);
  }
  const lines = content.split("\n");
  const cjkLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (CJK_RE.test(lines[i])) cjkLines.push(i + 1);
  }
  const maxAllowed = (ratchet && ratchet[rel]) || 0;
  if (cjkLines.length <= maxAllowed) return;
  errors.push(`[Gate 4] Disallowed CJK text in ${rel}:${cjkLines[0]} (${cjkLines.length} lines, max allowed ${maxAllowed}); keep Chinese exclusively in packages/i18n/locales/zh-CN/*.json`);
}

function runGate4ZeroCJK(errors) {
  let scannedFiles = 0;
  for (const spec of CJK_SCAN_SPECS) {
    const files = collectFiles(path.join(root, spec.dir), spec.exts, spec.skipTests, []);
    scannedFiles += files.length;
    for (const absPath of files) checkFileZeroCJK(absPath, spec.ratchet, errors);
  }
  return scannedFiles;
}

const errors = [];
const enCatalogs = runGate1(errors);
runGate2(enCatalogs, errors);
runGate3(errors);
const cjkScannedFiles = runGate4ZeroCJK(errors);

if (errors.length > 0) {
  console.error("I18N GATE FAILED:\n" + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

console.log(
  `I18N 4-GATE CHECK OK: Verified ${locales.length} locales x ${namespaces.length} namespaces (${Object.keys(enCatalogs.native).length} native, ${Object.keys(enCatalogs.web).length} web, ${Object.keys(enCatalogs.codes).length} codes, ${Object.keys(enCatalogs.im).length} im keys), 0 dead keys, 0 unauthorized native strings, 0 unauthorized CJK across ${cjkScannedFiles} files.`
);
