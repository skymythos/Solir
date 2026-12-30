#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const tsSpecPath = path.join(root, "packages/native-spec/src/index.ts");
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

const tauriRoot = path.join(root, "apps/desktop/src-tauri/src");
const declSrc = fs.readFileSync(path.join(tauriRoot, "bridge.rs"), "utf8");
const dispatchSrc = fs.readFileSync(path.join(tauriRoot, "lib.rs"), "utf8");
const nativeSrc = fs.readFileSync(path.join(tauriRoot, "native_commands.rs"), "utf8");
const sidecarSrc = fs.readFileSync(path.join(tauriRoot, "sidecar.rs"), "utf8");
const tauriCommands = new Map([
  ["cache.get", "cache_get_raw"],
  ["cache.put", "cache_put_raw"],
  ["link.send", "link_send_raw"],
  ["trust.publicKey", "trust_public_key"],
  ["trust.authorize", "trust_authorize"],
]);
const registeredCommands = Array.from(
  dispatchSrc.matchAll(/generate_handler!\s*\[((?:[^\[\]]|#\[cfg\([^\[\]]+\)\])*)\]/g),
  (match) => match[1]
).join(",");
const nativeRouteRegistered =
  /\bnative_commands::stave_native_invoke\b/.test(registeredCommands) &&
  /\bfn\s+stave_native_invoke\s*\(/.test(nativeSrc) &&
  /\bparse_native_command\(&method,\s*args\)/.test(nativeSrc);
function hasTauriRoute(method) {
  const command = tauriCommands.get(method);
  const generic = new RegExp(`"${method.replace(".", "\\.")}"\\s*=>`).test(nativeSrc);
  if (method === "link.onFrame")
    return !generic && sidecarSrc.includes("window.solirEmitLinkFrame");
  if (!command) return nativeRouteRegistered && generic;
  return (
    !generic &&
    new RegExp(`\\bfn\\s+${command}\\s*\\(`).test(dispatchSrc) &&
    new RegExp(`\\b${command}\\b`).test(registeredCommands)
  );
}
const missingDecl = desktopMethods.filter((m) => !declSrc.includes(`"${m}"`));
const missingDispatch = desktopMethods.filter((m) => !hasTauriRoute(m));
if (missingDecl.length || missingDispatch.length) {
  console.error(
    `INV-10 FAIL: Tauri bridge missing declarations [${missingDecl.join(", ")}] or invalid routes [${missingDispatch.join(", ")}]`
  );
  process.exit(1);
}

const tauriAdapterRel = "apps/canvas/src/bootstrap/tauriNativeModules.ts";
const tauriAdapterPath = path.join(root, tauriAdapterRel);
if (!fs.existsSync(tauriAdapterPath)) {
  console.error(`INV-10 FAIL: Missing Tauri renderer adapter at ${tauriAdapterRel}`);
  process.exit(1);
}
const tauriAdapterSrc = fs.readFileSync(tauriAdapterPath, "utf8");
const approvalSrc = fs.readFileSync(path.join(root, "apps/canvas/src/bootstrap/tauriApproval.ts"), "utf8");
const desktopAdapterSrc = fs.readFileSync(path.join(root, "apps/canvas/src/bootstrap/desktopNativeModules.ts"), "utf8");
if (!tauriAdapterSrc.includes('from "./desktopNativeModules"') || !tauriAdapterSrc.includes("createDesktopModules(")) {
  console.error("INV-10 FAIL: Tauri must bind the desktop native methods");
  process.exit(1);
}
const missingTauriAdapter = desktopMethods.filter((method) => {
  if (method === "trust.authorize")
    return !tauriAdapterSrc.includes("createTauriApproval(tauri)") ||
      !tauriAdapterSrc.includes("approval.authorize(") ||
      !approvalSrc.includes('invoke("trust_authorize"');
  if (method === "link.onFrame") return !tauriAdapterSrc.includes("solirEmitLinkFrame");
  const command = tauriCommands.get(method);
  if (command) return !tauriAdapterSrc.includes(`"${command}"`);
  const [mod, fn] = method.split(".");
  if (mod === "storage" && desktopAdapterSrc.includes(`dom.storage.${fn}`)) return false;
  return !desktopAdapterSrc.includes(`"${method}"`) && !tauriAdapterSrc.includes(`"${method}"`);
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

console.log("INV-10 OK: 21 Tauri native methods, adapter and Stave consumers, 16 iOS and Android methods, and one iOS bridge.");
