#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const tsSpecPath = path.join(root, "packages/native-spec/src/index.ts");
const tsParityPath = path.join(root, "packages/native-spec/src/component-parity.ts");

function extractConstStringArray(src, constName) {
  const re = new RegExp(`${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`);
  const match = src.match(re);
  if (!match) {
    console.error(`INV-10 FAIL: Missing ${constName} in packages/native-spec/src/index.ts`);
    process.exit(1);
  }
  return Array.from(match[1].matchAll(/"([^"]+)"/g), (m) => m[1]);
}

function collectFilesRecursive(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, predicate, out);
      continue;
    }
    if (predicate(entry.name, full)) out.push(full);
  }
  return out;
}

function parseParityEntries(src) {
  const blockRe = /\{[^{}]*?id:\s*"([^"]+)"[^{}]*?webFile:\s*"([^"]+)"[^{}]*?swiftFile:\s*"([^"]+)"[^{}]*?swiftNativeSurface:\s*"([^"]+)"[^{}]*?\}/gs;
  return Array.from(src.matchAll(blockRe), (m) => ({
    id: m[1],
    webFile: m[2],
    swiftFile: m[3],
    swiftNativeSurface: m[4],
  }));
}

function swiftSymbolDeclared(swiftSrc, symbolName) {
  const declRe = new RegExp(`\\b(?:struct|class|enum|actor|protocol|typealias)\\s+${symbolName}\\b`);
  return declRe.test(swiftSrc);
}

function assertNoLegacyHandlers(content, relFile, legacyHandlers) {
  for (const legacy of legacyHandlers) {
    if (!content.includes(legacy)) continue;
    console.error(`INV-10 BRIDGE FAIL: Legacy macOS handler "${legacy}" still referenced in ${relFile}`);
    process.exit(1);
  }
}

function collectStaleParitySymbols(entry, swiftSrc) {
  const stale = [];
  const referencedSymbols = Array.from(
    entry.swiftNativeSurface.matchAll(/\bSolir[A-Z][A-Za-z0-9_]*\b/g),
    (m) => m[0]
  );
  for (const sym of referencedSymbols) {
    if (!swiftSymbolDeclared(swiftSrc, sym)) {
      stale.push(`${entry.id}: symbol "${sym}" not declared in ${entry.swiftFile}`);
    }
  }
  return stale;
}

const tsSpec = fs.readFileSync(tsSpecPath, "utf8");
const baseMethods = extractConstStringArray(tsSpec, "NATIVE_BASE_METHODS");
const desktopOnlyMethods = extractConstStringArray(tsSpec, "NATIVE_DESKTOP_ONLY_METHODS");
const desktopMethods = [...baseMethods, ...desktopOnlyMethods];
const mobileMethods = [...baseMethods];

if (baseMethods.length !== 16 || desktopOnlyMethods.length !== 5 || desktopMethods.length !== 21) {
  console.error(
    `INV-10 FAIL: Unexpected native method counts (base=${baseMethods.length}, desktopOnly=${desktopOnlyMethods.length}, total=${desktopMethods.length})`
  );
  process.exit(1);
}

const DESKTOP_CHECKS = [
  {
    name: "macOS (Swift)",
    declRel: "apps/macos/Sources/SolirMacOS/SolirNativeSpecBridge.swift",
    dispatchRel: "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift",
    branchPattern: (m) => new RegExp(`case\\s+"${m.replace(".", "\\.")}"\\s*:`),
  },
  {
    name: "Windows/Linux (Rust Tauri)",
    declRel: "apps/desktop/src-tauri/src/bridge.rs",
    dispatchRel: "apps/desktop/src-tauri/src/lib.rs",
    branchPattern: (m) => new RegExp(`"${m.replace(".", "\\.")}"\\s*=>`),
  },
  {
    name: "Desktop Electron (Main Host)",
    declRel: "apps/electron/src/main/ipcParsers.ts",
    dispatchRel: "apps/electron/src/main/nativeModulesHost.ts",
    branchPattern: (m) => new RegExp(`command\\.method\\s*===\\s*"${m.replace(".", "\\.")}"`),
  },
];

for (const check of DESKTOP_CHECKS) {
  const declPath = path.join(root, check.declRel);
  const dispatchPath = path.join(root, check.dispatchRel);
  if (!fs.existsSync(declPath) || !fs.existsSync(dispatchPath)) {
    console.error(`INV-10 FAIL: Missing ${check.name} files (${check.declRel} / ${check.dispatchRel})`);
    process.exit(1);
  }
  const declSrc = fs.readFileSync(declPath, "utf8");
  const missingDecl = desktopMethods.filter((m) => !declSrc.includes(`"${m}"`));
  if (missingDecl.length > 0) {
    console.error(`INV-10 FAIL: ${check.name} bridge declaration missing: ${missingDecl.join(", ")}`);
    process.exit(1);
  }
  const dispatchSrc = fs.readFileSync(dispatchPath, "utf8");
  const missingDispatch = desktopMethods.filter((m) => !check.branchPattern(m).test(dispatchSrc));
  if (missingDispatch.length > 0) {
    console.error(
      `INV-10 ANTI-HOLLOWING FAIL: ${check.name} (${check.dispatchRel}) missing real dispatch branches for: ${missingDispatch.join(", ")}`
    );
    process.exit(1);
  }
}

const electronAdapterRel = "apps/canvas/src/bootstrap/electronNativeModules.ts";
const electronAdapterPath = path.join(root, electronAdapterRel);
if (!fs.existsSync(electronAdapterPath)) {
  console.error(`INV-10 FAIL: Missing Electron renderer adapter at ${electronAdapterRel}`);
  process.exit(1);
}
const electronAdapterSrc = fs.readFileSync(electronAdapterPath, "utf8");
const missingElectronAdapter = desktopMethods.filter((method) => {
  if (electronAdapterSrc.includes(`"${method}"`)) return false;
  const [mod, fn] = method.split(".");
  if (mod === "link" && electronAdapterSrc.includes(`bridge.link.${fn}`)) return false;
  if (mod === "storage" && electronAdapterSrc.includes(`dom.storage.${fn}`)) return false;
  return true;
});
if (missingElectronAdapter.length > 0) {
  console.error(
    `INV-10 ANTI-HOLLOWING FAIL: Electron renderer adapter (${electronAdapterRel}) missing methods: ${missingElectronAdapter.join(", ")}`
  );
  process.exit(1);
}

const MOBILE_CHECKS = [
  { name: "iOS (Swift)", rel: "apps/ios/Sources/SolirIOS/SolirIOSClient.swift" },
  { name: "Android (Kotlin)", rel: "apps/android/app/src/main/java/ai/solir/app/NativeSpecBridge.kt" },
];

for (const mobile of MOBILE_CHECKS) {
  const full = path.join(root, mobile.rel);
  if (!fs.existsSync(full)) {
    console.error(`INV-10 FAIL: Missing ${mobile.name} bridge at ${mobile.rel}`);
    process.exit(1);
  }
  const src = fs.readFileSync(full, "utf8");
  const missing = mobileMethods.filter((m) => !src.includes(`"${m}"`));
  if (missing.length > 0) {
    console.error(`INV-10 FAIL: ${mobile.name} missing mobile methods: ${missing.join(", ")}`);
    process.exit(1);
  }
  const forbidden = desktopOnlyMethods.filter((m) => src.includes(`"${m}"`));
  if (forbidden.length > 0) {
    console.error(`INV-10 TIER FAIL: ${mobile.name} must not declare desktop-only methods: ${forbidden.join(", ")}`);
    process.exit(1);
  }
}

const macSwiftFiles = collectFilesRecursive(path.join(root, "apps/macos/Sources"), (name) => name.endsWith(".swift"));
const allMacHandlers = [];
const legacyHandlers = ["solirLink", "solirTrust", "solirComponentBridge"];

for (const swiftFile of macSwiftFiles) {
  const content = fs.readFileSync(swiftFile, "utf8");
  const relFile = path.relative(root, swiftFile).split(path.sep).join("/");
  for (const m of content.matchAll(/userContentController\.add\([^,]+,\s*name:\s*"([^"]+)"\)/g)) {
    allMacHandlers.push({ file: relFile, name: m[1] });
  }
  assertNoLegacyHandlers(content, relFile, legacyHandlers);
}

const expectedBridgeFile = "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift";
if (allMacHandlers.length !== 1 || allMacHandlers[0].name !== "solirBridge" || allMacHandlers[0].file !== expectedBridgeFile) {
  const found = allMacHandlers.map((h) => `${h.file}:${h.name}`).join(", ");
  console.error(
    `INV-10 BRIDGE FAIL: macOS WKWebView must register exactly 1 WKScriptMessageHandler ("solirBridge") in ${expectedBridgeFile}, found: [${found}]`
  );
  process.exit(1);
}

const staveSrcFiles = collectFilesRecursive(
  path.join(root, "packages/stave/src"),
  (name) => name.endsWith(".ts") && !name.endsWith(".test.ts")
);
const staveCorpus = staveSrcFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
const unconsumedMethods = [];
for (const method of desktopMethods) {
  const [mod, fn] = method.split(".");
  const directRe = new RegExp(`\\.${mod}\\??\\.${fn}\\s*\\(`);
  const boundRe = new RegExp(`\\.${mod}\\b[\\s\\S]{0,400}?\\.${fn}\\s*\\(`);
  if (!directRe.test(staveCorpus) && !boundRe.test(staveCorpus)) unconsumedMethods.push(method);
}
if (unconsumedMethods.length > 0) {
  console.error(`INV-10 ALIGNMENT FAIL: NativeModules primitives not consumed in @solir/stave: ${unconsumedMethods.join(", ")}`);
  process.exit(1);
}

const tsParity = fs.readFileSync(tsParityPath, "utf8");
const swiftParityPath = path.join(root, "apps/macos/Sources/SolirMacOS/SolirNativeSpecBridge.swift");
const swiftParity = fs.readFileSync(swiftParityPath, "utf8");
const parityEntries = parseParityEntries(tsParity);
const idMatches = Array.from(tsParity.matchAll(/id:\s*"([^"]+)"/g), (m) => m[1]);

if (parityEntries.length !== idMatches.length) {
  console.error(`PARITY FAIL: Parsed ${parityEntries.length} parity entries, expected ${idMatches.length} in packages/native-spec/src/component-parity.ts`);
  process.exit(1);
}

const missingIds = idMatches.filter((id) => !swiftParity.includes(`"${id}"`));
if (missingIds.length > 0) {
  console.error(`PARITY FAIL: Swift NativeComponentParity missing IDs: ${missingIds.join(", ")}`);
  process.exit(1);
}

const staleSymbols = [];
for (const entry of parityEntries) {
  if (!fs.existsSync(path.join(root, entry.webFile))) {
    console.error(`PARITY FAIL: Referenced 1:1 component webFile does not exist: ${entry.webFile}`);
    process.exit(1);
  }
  const swiftFull = path.join(root, entry.swiftFile);
  if (!fs.existsSync(swiftFull)) {
    console.error(`PARITY FAIL: Referenced 1:1 component swiftFile does not exist: ${entry.swiftFile}`);
    process.exit(1);
  }
  const swiftSrc = fs.readFileSync(swiftFull, "utf8");
  staleSymbols.push(...collectStaleParitySymbols(entry, swiftSrc));
}

if (staleSymbols.length > 0) {
  console.error(
    "PARITY SYMBOL FAIL: Stale swiftNativeSurface symbol reference(s) in packages/native-spec/src/component-parity.ts:\n" +
      staleSymbols.map((s) => `  - ${s}`).join("\n")
  );
  process.exit(1);
}

console.log(
  `INV-10 + ANTI-HOLLOWING PARITY OK: Verified 21/21 desktop real dispatch branches (Electron main+adapter + macOS single-channel solirBridge + Tauri), 16/16 truthful mobile parity (iOS/Android), 21/21 @solir/stave consumption, and ${idMatches.length} 1:1 React<->Swift components with live symbol checks.`
);
