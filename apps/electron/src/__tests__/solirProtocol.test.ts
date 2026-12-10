import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSolirAssetPath } from "../main/solirProtocolResolver";

describe("solir:// path-traversal-safe asset resolver", () => {
  let rootDir = "";
  let outsideDir = "";

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-proto-root-"));
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-proto-out-"));
    fs.mkdirSync(path.join(rootDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(rootDir, "index.html"), "<html>solir</html>");
    fs.writeFileSync(path.join(rootDir, "assets", "app.js"), "console.log('ok');");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret");
    fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(rootDir, "assets", "escape.txt"));
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  it("resolves index.html, static assets, and SPA routes inside asset root", () => {
    const rootHit = resolveSolirAssetPath("solir://app/", rootDir);
    expect(rootHit?.mimeType).toBe("text/html; charset=utf-8");
    expect(rootHit?.filePath.endsWith("index.html")).toBe(true);

    const jsHit = resolveSolirAssetPath("solir://app/assets/app.js", rootDir);
    expect(jsHit?.mimeType).toBe("text/javascript; charset=utf-8");
    expect(jsHit?.filePath.endsWith(path.join("assets", "app.js"))).toBe(true);

    const spaHit = resolveSolirAssetPath("solir://app/workspace/thread-42", rootDir);
    expect(spaHit?.filePath.endsWith("index.html")).toBe(true);
  });

  it("blocks path traversal, encoded traversal, symlinks escaping root, and foreign schemes", () => {
    expect(resolveSolirAssetPath("solir://app/../secret.txt", rootDir)).toBeNull();
    expect(resolveSolirAssetPath("solir://app/%2e%2e/secret.txt", rootDir)).toBeNull();
    expect(resolveSolirAssetPath("solir://app/assets/escape.txt", rootDir)).toBeNull();
    expect(resolveSolirAssetPath("solir://app/assets\\app.js", rootDir)).toBeNull();
    expect(resolveSolirAssetPath("solir://app/assets/missing.js", rootDir)).toBeNull();
    expect(resolveSolirAssetPath("solir://evil/index.html", rootDir)).toBeNull();
    expect(resolveSolirAssetPath("https://app/index.html", rootDir)).toBeNull();
  });
});
