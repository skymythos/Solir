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
  if (!fs.existsSync(dir)) return out;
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

function assertNoLegacyHandlers(content, relFile, legacyHandlers) {
  for (const legacy of legacyHandlers) {
    if (!content.includes(legacy)) continue;
    console.error(`INV-10 BRIDGE FAIL: Legacy handler "${legacy}" still referenced in ${relFile}`);
    process.exit(1);
  }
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
    name: "Desktop (Rust Tauri 2)",
    declRel: "apps/desktop/src-tauri/src/bridge.rs",
    dispatchRel: "apps/desktop/src-tauri/src/lib.rs",
    branchPattern: (m) => new RegExp(`"${m.replace(".", "\\.")}"\\s*=>`),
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

const tauriAdapterRel = "apps/canvas/src/bootstrap/tauriNativeModules.ts";
const tauriAdapterPath = path.join(root, tauriAdapterRel);
if (!fs.existsSync(tauriAdapterPath)) {
  console.error(`INV-10 FAIL: Missing Tauri renderer adapter at ${tauriAdapterRel}`);
  process.exit(1);
}
const tauriAdapterSrc = fs.readFileSync(tauriAdapterPath, "utf8");
const missingTauriAdapter = desktopMethods.filter((method) => {
  if (tauriAdapterSrc.includes(`"${method}"`)) return false;
  if (method === "cache.get" && tauriAdapterSrc.includes("cache_get_raw")) return false;
  if (method === "cache.put" && tauriAdapterSrc.includes("cache_put_raw")) return false;
  if (method === "link.send" && tauriAdapterSrc.includes("link_send_raw")) return false;
  if (method === "link.onFrame" && tauriAdapterSrc.includes("solirEmitLinkFrame")) return false;
  if (method === "trust.publicKey" && tauriAdapterSrc.includes("trust_public_key")) return false;
  if (method === "trust.authorize" && tauriAdapterSrc.includes("trust_authorize")) return false;
  const [mod, fn] = method.split(".");
  if (mod === "storage" && tauriAdapterSrc.includes(`dom.storage.${fn}`)) return false;
  return true;
});
if (missingTauriAdapter.length > 0) {
  console.error(
    `INV-10 ANTI-HOLLOWING FAIL: Tauri renderer adapter (${tauriAdapterRel}) missing methods: ${missingTauriAdapter.join(", ")}`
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

const iosSwiftFiles = collectFilesRecursive(path.join(root, "apps/ios/Sources"), (name) => name.endsWith(".swift"));
const allIosHandlers = [];
const legacyHandlers = ["solirLink", "solirTrust", "solirComponentBridge", "solirNativeBridge"];

for (const swiftFile of iosSwiftFiles) {
  const content = fs.readFileSync(swiftFile, "utf8");
  const relFile = path.relative(root, swiftFile).split(path.sep).join("/");
  for (const m of content.matchAll(/userContentController\.add\([^,]+,\s*name:\s*"([^"]+)"\)/g)) {
    allIosHandlers.push({ file: relFile, name: m[1] });
  }
  assertNoLegacyHandlers(content, relFile, legacyHandlers);
}

const expectedBridgeFile = "apps/ios/Sources/SolirIOS/SolirIOSApp.swift";
if (allIosHandlers.length !== 1 || allIosHandlers[0].name !== "solirBridge" || allIosHandlers[0].file !== expectedBridgeFile) {
  const found = allIosHandlers.map((h) => `${h.file}:${h.name}`).join(", ");
  console.error(
    `INV-10 BRIDGE FAIL: iOS WKWebView must register exactly 1 WKScriptMessageHandler ("solirBridge") in ${expectedBridgeFile}, found: [${found}]`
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
const parityEntries = parseParityEntries(tsParity);
const idMatches = Array.from(tsParity.matchAll(/id:\s*"([^"]+)"/g), (m) => m[1]);

if (parityEntries.length !== idMatches.length) {
  console.error(`PARITY FAIL: Parsed ${parityEntries.length} parity entries, expected ${idMatches.length} in packages/native-spec/src/component-parity.ts`);
  process.exit(1);
}

for (const entry of parityEntries) {
  if (!fs.existsSync(path.join(root, entry.webFile))) {
    console.error(`PARITY FAIL: Referenced component webFile does not exist: ${entry.webFile}`);
    process.exit(1);
  }
  if (!fs.existsSync(path.join(root, entry.swiftFile))) {
    console.error(`PARITY FAIL: Referenced native file does not exist: ${entry.swiftFile}`);
    process.exit(1);
  }
}

console.log(
  `INV-10 + ANTI-HOLLOWING PARITY OK: Verified 21/21 desktop real dispatch branches (unified Tauri 2 + adapter), 16/16 truthful mobile parity (iOS single-channel solirBridge + Android), 21/21 @solir/stave consumption, and ${idMatches.length} component parity entries.`
);
