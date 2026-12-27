#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { auditNativeUsage, toCamel, toPascal, toUpperSnake } from "./i18n-keys.mjs";
import { HAN, parseCatalog, placeholders, webAudit } from "./check-i18n-web.mjs";

const root = process.cwd();
const localesDir = path.join(root, "packages/i18n/locales");
const namespaces = ["native", "web", "codes", "im"];
const locales = ["en-US", "zh-CN"];
const SWIFT_UI_LITERAL_RE = /(?:Text|Button|Label|Picker|TextField|\.help)\(\s*"([^"\n]+)"/g;
const ALLOWLIST_EXACT = new Set(["", "Solir", "⌘K", "Iroh P2P", "Solir · solird", "Diff", "Local", "solir-tray"]);
const SKIP_DIRS = new Set(["Generated", "generated", ".build", "target", "node_modules", "dist", "pb"]);

const CJK_SCAN_SPECS = [
  { dir: ".agents/skills", exts: [".md", ".sh"] },
  { dir: ".github/workflows", exts: [".yaml", ".yml"] },
  { dir: "docs", exts: [".md"] },
  { dir: "context-kg", exts: [".md"] },
  { dir: "deploy", exts: [".md", ".sh"] },
  { dir: "runtime", exts: [".md", ".mjs"] },
  { dir: "crates", exts: [".rs"] },
  { dir: "proto", exts: [".proto"] },
  { dir: "formal", exts: [".tla", ".lean"] },
  { dir: "scripts", exts: [".go", ".js", ".mjs", ".cjs", ".sh", ".py", ".swift"] },
  { dir: "tests", exts: [".mjs", ".js", ".ts", ".sh", ".md"] },
  { dir: "packages/protocol/src", exts: [".ts", ".tsx", ".js", ".mjs"] },
  { dir: "packages/native-spec/src", exts: [".ts", ".tsx", ".js", ".mjs"] },
  { dir: "packages/i18n/locales/en-US", exts: [".json"] },
  { dir: "packages/i18n/src", exts: [".ts", ".tsx", ".js", ".mjs"] },
  { dir: "packages/stave/src", exts: [".ts", ".tsx", ".js", ".mjs"] },
  { dir: "packages/ui-react/src", exts: [".ts", ".tsx", ".js", ".mjs"] },
  { dir: "apps/canvas/src", exts: [".ts", ".tsx", ".js", ".mjs"] },
  { dir: "apps/desktop/native", exts: [".swift", ".c", ".h"] },
  { dir: "apps/ios/Sources", exts: [".swift"] },
  { dir: "apps/android/app/src/main/java", exts: [".kt"] },
  { dir: "apps/desktop/src-tauri", exts: [".rs"] },
];

function isGeneratedName(name) {
  return name.includes("_gen.") || name.includes(".gen.") || name.includes("Gen.") || name.includes(".pb.") || name.endsWith("_pb.ts");
}

function collectFiles(dir, exts, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      collectFiles(full, exts, out);
      continue;
    }
    if (entry.isDirectory() || isGeneratedName(entry.name)) continue;
    if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function readAllText(dir, ext) {
  return collectFiles(dir, [ext], []).map((f) => fs.readFileSync(f, "utf8")).join("\n");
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

function readCatalog(loc, ns, errors) {
  const file = loc + "/" + ns + ".json";
  return parseCatalog(file, fs.readFileSync(path.join(localesDir, file), "utf8"), errors);
}

function validateLocaleFile(ctx, errors) {
  const locObj = readCatalog(ctx.loc, ctx.ns, errors);
  for (const k of ctx.enKeys) {
    if (!Object.hasOwn(locObj, k)) { errors.push(`[Gate 1] Missing key "${k}" in ${ctx.loc}/${ctx.ns}.json`); continue; }
    const expectedPh = placeholders(ctx.enObj[k]);
    const actualPh = placeholders(locObj[k]);
    if (expectedPh.join(",") !== actualPh.join(",")) {
      errors.push(`[Gate 1] Placeholder mismatch for "${k}" in ${ctx.loc}/${ctx.ns}.json: expected [${expectedPh.join(", ")}], got [${actualPh.join(", ")}]`);
    }
  }
  for (const k of Object.keys(locObj).toSorted()) {
    if (!Object.hasOwn(ctx.enObj, k)) errors.push(`[Gate 1] Orphan key "${k}" in ${ctx.loc}/${ctx.ns}.json (not in en-US)`);
  }
}

function runGate1(errors) {
  const enCatalogs = {};
  for (const ns of namespaces) {
    const enObj = readCatalog("en-US", ns, errors);
    enCatalogs[ns] = enObj;
    const enKeys = Object.keys(enObj).toSorted();
    for (const loc of locales.slice(1)) validateLocaleFile({ loc, ns, enObj, enKeys }, errors);
  }
  return enCatalogs;
}

function checkGoImParity(imCatalog, errors) {
  const goImText = ["internal/plugins", "internal/clef"]
    .flatMap((dir) => collectFiles(path.join(root, dir), [".go"], []))
    .filter((file) => !file.endsWith("_test.go"))
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
  const goImRefs = new Set([
    ...Array.from(goImText.matchAll(/i18n\.T\([^,]+,\s*"([^"]+)"/g), (m) => m[1]),
    ...Array.from(goImText.matchAll(/(?:\b[a-zA-Z_][a-zA-Z0-9_]*|i18n\.ForLocale\([^)]*\))\.T\(\s*"([^"]+)"/g), (m) => m[1]),
  ]);
  for (const key of goImRefs) {
    if (!(key in imCatalog)) errors.push(`[Gate 2] Go internal/plugins or internal/clef references unknown im.json key: "${key}"`);
  }
  for (const key of Object.keys(imCatalog)) {
    if (!goImRefs.has(key)) errors.push(`[Gate 2] Dead im.json key never referenced in internal/plugins or internal/clef: "${key}"`);
  }
}

function isNativeKeyConsumed(key, corpora) {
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
      readAllText(path.join(root, "apps/ios/Sources/SolirIOS"), ".swift") +
      "\n" +
      readAllText(path.join(root, "apps/desktop/native"), ".swift"),
    kotlin: readAllText(path.join(root, "apps/android/app/src/main/java/ai/solir/app"), ".kt"),
    rust: readAllText(path.join(root, "apps/desktop/src-tauri/src"), ".rs"),
    react: readAllText(path.join(root, "packages/ui-react/src/components"), ".tsx") + "\n" + readAllText(path.join(root, "apps/canvas/src/bootstrap"), ".ts"),
  };
  const locked = JSON.parse(fs.readFileSync(path.join(root, "packages/i18n/native-schema.lock.json"), "utf8"));
  const retired = JSON.parse(fs.readFileSync(path.join(root, "packages/i18n/native-retired.json"), "utf8"));
  auditNativeUsage(enCatalogs.native, locked.keys, retired, (key) => isNativeKeyConsumed(key, corpora), errors);
}

function countSwiftAdHocHelpers(relSlash, content) {
  const code = content.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
  let total = (code.match(/\bSolirL10n\b/g) || []).length + (code.match(/\bregistry\.t\s*\(/g) || []).length;
  if (!relSlash.endsWith("/SolirI18nStore.swift")) total += (code.match(/\bfunc\s+t\s*\(/g) || []).length;
  return total;
}

function checkSwiftI18nFile(rel, content, errors) {
  const hits = Array.from(content.matchAll(SWIFT_UI_LITERAL_RE), (m) => m[1]).filter((s) => !isTechnicalLiteral(s));
  if (hits.length) {
    errors.push(`[Gate 3] Hardcoded Swift UI text in ${rel}: ${hits.join(", ")}`);
  }
  if (countSwiftAdHocHelpers(rel, content)) {
    errors.push(`[Gate 3] Ad-hoc translation helpers in ${rel}. Use SolirI18nStore.`);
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
  for (const absPath of collectFiles(path.join(root, "apps/desktop/native"), [".swift"], [])) {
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

function checkSource(absPath, errors, audit) {
  const rel = path.relative(root, absPath).split(path.sep).join("/");
  const content = fs.readFileSync(absPath, "utf8");
  if (/^(?:packages\/(?:ui-react|stave)|apps\/canvas)\/src\/.*\.[jt]sx?$/.test(rel) && !/\.test\.|\/__tests__\//.test(rel)) {
    audit.collect(rel, content);
  }
  const lines = content.split("\n");
  const cjkLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (HAN.test(lines[i])) cjkLines.push(i + 1);
  }
  if (!cjkLines.length) return;
  errors.push(`[Gate 4] Disallowed CJK text in ${rel}:${cjkLines[0]} (${cjkLines.length} lines); keep Chinese exclusively in packages/i18n/locales/zh-CN/*.json`);
}

function runGate4ZeroCJK(errors, audit) {
  const docs = ["README.md", "AGENTS.md", "CONTRIBUTING.md", "apps/desktop/README.md", "tests/README.md"];
  for (const file of docs) checkSource(path.join(root, file), errors, audit);
  let scannedFiles = docs.length;
  for (const spec of CJK_SCAN_SPECS) {
    const files = collectFiles(path.join(root, spec.dir), spec.exts, []);
    scannedFiles += files.length;
    for (const absPath of files) checkSource(absPath, errors, audit);
  }
  return scannedFiles;
}

if (process.argv.includes("--self-test")) await import("./check-i18n.test.mjs");

const errors = [];
const enCatalogs = runGate1(errors);
runGate2(enCatalogs, errors);
runGate3(errors);
const audit = webAudit(enCatalogs, errors);
const cjkScannedFiles = runGate4ZeroCJK(errors, audit);
const pluginKeys = JSON.parse(execFileSync("go", ["run", "./scripts/plugin-keys"], { encoding: "utf8" }));
for (const [plugin, keys] of Object.entries(pluginKeys)) audit.collectPluginFields(plugin, keys);
audit.finish();

if (errors.length > 0) {
  console.error("I18N GATE FAILED:\n" + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

console.log(
  `I18N 4-GATE CHECK OK: Verified ${locales.length} locales x ${namespaces.length} namespaces (${Object.keys(enCatalogs.native).length} native, ${Object.keys(enCatalogs.web).length} web, ${Object.keys(enCatalogs.codes).length} codes, ${Object.keys(enCatalogs.im).length} im keys), 0 unused web/native/im keys, 0 unauthorized native strings, 0 unauthorized CJK across ${cjkScannedFiles} files.`
);
