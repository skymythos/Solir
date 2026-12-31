import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareTestApp, requireAgent, requireBackgroundApp, testBinaries } from "./cua-dock.mjs";

const agent = {
  CFBundleExecutable: "Solir",
  CFBundleIdentifier: "ai.solir.desktop.cua",
  LSUIElement: true,
};

test("only a Dock-free test bundle without production links can launch", () => {
  requireAgent(agent);
  for (const patch of [
    { CFBundleIdentifier: "ai.solir.desktop" },
    { CFBundleExecutable: "Other" },
    { LSUIElement: undefined },
    { LSUIElement: "true" },
    { LSUIElement: false },
    { CFBundleURLTypes: [] },
  ]) {
    assert.throws(() => requireAgent({ ...agent, ...patch }), /Dock isolation/);
  }
});

test("a foreground, unrecognized or regular app stops background input", () => {
  const running = { identifier: agent.CFBundleIdentifier, policy: 1, active: false };
  requireBackgroundApp(running);
  for (const patch of [
    { identifier: "ai.solir.desktop" },
    { policy: 0 },
    { policy: 2 },
    { policy: undefined },
    { active: true },
    { active: undefined },
  ]) {
    assert.throws(() => requireBackgroundApp({ ...running, ...patch }), /background isolation/);
  }
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "solir-dock-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = join(home, "original.app");
  const bin = join(source, "Contents/MacOS");
  const executable = join(bin, "Solir");
  const plist = join(source, "Contents/Info.plist");
  mkdirSync(bin, { recursive: true });
  execFileSync("/usr/bin/cc", ["-x", "c", "-", "-o", executable], {
    input: "int main(void) { return 1; }",
  });
  const info = {
    CFBundleIdentifier: "ai.solir.desktop",
    CFBundlePackageType: "APPL",
    CFBundleExecutable: "Solir",
    CFBundleURLTypes: [{ CFBundleURLSchemes: ["solir"] }],
  };
  execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", plist, "-"], {
    input: JSON.stringify(info),
  });
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", source]);
  return { home, source, executable, plist };
}

const mac = { skip: process.platform !== "darwin" };

test("staging preserves the signed original and refuses a changed copy on reuse", mac, (t) => {
  const { home, source, executable, plist } = fixture(t);
  const original = [readFileSync(executable), readFileSync(plist)];
  prepareTestApp(home, source);
  const bin = testBinaries(home);
  assert.equal(bin, join(home, "Solir.app/Contents/MacOS"));
  assert.equal(testBinaries(home), bin);
  assert.throws(() => prepareTestApp(home, source));
  writeFileSync(join(bin, "../Info.plist"), original[1]);
  assert.throws(() => testBinaries(home));
  assert.deepEqual([readFileSync(executable), readFileSync(plist)], original);
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", source]);
});

test("an older shell cannot fall back to the production launch policy", mac, (t) => {
  const { home, source, executable } = fixture(t);
  utimesSync(executable, 1, 1);
  assert.throws(() => prepareTestApp(home, source), /Rebuild Solir/);
  assert.throws(() => testBinaries(home), /Dock isolation/);
});
