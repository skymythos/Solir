import { execFileSync } from "node:child_process";
import { constants, cpSync, lstatSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const sourceApp = resolve(import.meta.dirname, "../../dist/Solir.app");
const launcher = resolve(import.meta.dirname, "../../apps/desktop/src-tauri/src/lib.rs");
const testId = "ai.solir.desktop.cua";
const accessoryPolicy = 1;

function run(tool, args) {
  return execFileSync("/usr/bin/" + tool, args, { encoding: "utf8", timeout: 15000 });
}

function signedInfo(app) {
  run("codesign", ["--verify", "--deep", "--strict", app]);
  return JSON.parse(
    run("plutil", ["-convert", "json", "-o", "-", join(app, "Contents/Info.plist")])
  );
}

export function requireAgent(info) {
  if (
    info.CFBundleIdentifier !== testId ||
    info.CFBundleExecutable !== "Solir" ||
    info.LSUIElement !== true ||
    Object.hasOwn(info, "CFBundleURLTypes")
  )
    throw new Error("Refusing a desktop test application without Dock isolation");
}

export function prepareTestApp(home, source = sourceApp) {
  const root = lstatSync(home);
  if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o077) !== 0)
    throw new Error("A private runner directory is required");
  const app = join(home, "Solir.app");
  cpSync(source, app, {
    recursive: true,
    force: false,
    errorOnExist: true,
    mode: constants.COPYFILE_FICLONE,
  });
  const info = signedInfo(app);
  if (info.CFBundleIdentifier !== "ai.solir.desktop" || info.CFBundleExecutable !== "Solir")
    throw new Error("Expected the signed Solir desktop bundle");
  if (statSync(join(source, "Contents/MacOS/Solir")).mtimeMs < statSync(launcher).mtimeMs)
    throw new Error("Rebuild Solir.app before desktop testing");
  const plist = join(app, "Contents/Info.plist");
  run("plutil", ["-replace", "CFBundleIdentifier", "-string", testId, plist]);
  run("plutil", ["-replace", "LSUIElement", "-bool", "true", plist]);
  if (info.CFBundleURLTypes) run("plutil", ["-remove", "CFBundleURLTypes", plist]);
  run("codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements,flags", app]);
  requireAgent(signedInfo(app));
}

export function testBinaries(home) {
  const app = join(home, "Solir.app");
  requireAgent(signedInfo(app));
  return join(app, "Contents/MacOS");
}

export function requireBackgroundApp({ identifier, policy, active }) {
  if (identifier !== testId || policy !== accessoryPolicy || active !== false)
    throw new Error("Desktop test process lost background isolation");
}
