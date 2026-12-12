import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE_SPEC_METHODS, type ApprovalPrompt } from "@solir/native-spec";
import { parseNativeInvokeEnvelope } from "../main/ipcParsers";
import { SecretCustodyVault, type SecretCipherAdapter } from "../main/secretCustody";
import { parsePersistSecretsLine } from "../main/solirdControlProtocol";
import { buildCanonicalApprovalMessage, ElectronTrustSigner } from "../main/trustSigner";

function createMockCipher(): SecretCipherAdapter {
  const prefix = "enc:v1:";
  return {
    isAvailable: () => true,
    encryptString(plaintext: string): Buffer {
      const reversed = plaintext.split("").toReversed().join("");
      return Buffer.from(`${prefix}${reversed}`, "utf8");
    },
    decryptString(ciphertext: Buffer): string {
      const decoded = ciphertext.toString("utf8");
      if (!decoded.startsWith(prefix)) {
        throw new Error("corrupt ciphertext");
      }
      return decoded.slice(prefix.length).split("").toReversed().join("");
    },
  };
}

describe("SecretCustodyVault write-only isolation and ElectronTrustSigner", () => {
  let vaultDir = "";

  beforeEach(() => {
    vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-vault-test-"));
  });

  afterEach(() => {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  });

  it("keeps secrets encrypted on disk (0600), hides getSecret from renderer, and streams sync", () => {
    const cipher = createMockCipher();
    const vault = new SecretCustodyVault(vaultDir, cipher);
    const syncEvents: { setMap: Record<string, string>; deleteKeys: readonly string[] }[] = [];
    vault.onSync((setMap, deleteKeys) => syncEvents.push({ setMap, deleteKeys }));

    const rendererSurface = vault.createRendererSurface();
    expect("getSecret" in rendererSurface).toBe(false);
    expect("exportAllForSidecar" in rendererSurface).toBe(false);
    expect(rendererSurface.hasKey("OPENAI_API_KEY")).toBe(false);

    rendererSurface.setSecret("OPENAI_API_KEY", "sk-super-secret-value");
    expect(rendererSurface.hasKey("OPENAI_API_KEY")).toBe(true);
    expect(syncEvents).toHaveLength(1);
    expect(syncEvents[0]?.setMap).toEqual({ OPENAI_API_KEY: "sk-super-secret-value" });

    const vaultFile = path.join(vaultDir, "secrets.enc.json");
    const rawDisk = fs.readFileSync(vaultFile, "utf8");
    expect(rawDisk.includes("sk-super-secret-value")).toBe(false);
    const mode = fs.statSync(vaultFile).mode & 0o777;
    expect(mode).toBe(0o600);

    const reloaded = new SecretCustodyVault(vaultDir, cipher);
    expect(reloaded.hasKey("OPENAI_API_KEY")).toBe(true);
    expect(reloaded.exportAllForSidecar()).toEqual({
      OPENAI_API_KEY: "sk-super-secret-value",
    });

    rendererSurface.deleteSecret("OPENAI_API_KEY");
    expect(rendererSurface.hasKey("OPENAI_API_KEY")).toBe(false);
    expect(syncEvents[1]?.deleteKeys).toEqual(["OPENAI_API_KEY"]);
  });

  it("persists encrypted Ed25519 key and signs canonical approval payloads", async () => {
    const cipher = createMockCipher();
    const prompt: ApprovalPrompt = {
      approvalId: "apr-1",
      challengeHash: "abc123def",
      nonce: "nonce-999",
      riskLevel: "critical",
      textKeyIndex: 1,
      textArgs: ["git push"],
      targetResource: "repo/main",
      impactScope: "remote-write",
      allowRememberForProject: false,
      expiresAtUnix: 1900000000,
    };

    const signer = new ElectronTrustSigner(vaultDir, cipher, {
      async authorize() {
        return { grantScope: "once", actor: "macOS TouchID" };
      },
    });
    expect(signer.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);

    const decision = await signer.authorize(prompt);
    expect(decision.grantScope).toBe("once");
    expect(decision.actor).toBe("macOS TouchID");
    expect(decision.publicKeyHex).toBe(signer.publicKeyHex);
    expect(
      signer.verifyApproval(prompt.challengeHash, prompt.nonce, "once", decision.signatureHex)
    ).toBe(true);
    expect(
      signer.verifyApproval(prompt.challengeHash, prompt.nonce, "project", decision.signatureHex)
    ).toBe(false);

    const reloaded = new ElectronTrustSigner(vaultDir, cipher, {
      async authorize() {
        return { grantScope: "deny", actor: "Electron Host" };
      },
    });
    expect(reloaded.publicKeyHex).toBe(signer.publicKeyHex);
    expect(() => buildCanonicalApprovalMessage("bad|hash", "n", "once")).toThrow();
  });

  it("parses all 21 Desktop NativeModules methods at L0 IPC boundary", () => {
    const sampleArgs: Record<string, Record<string, unknown>> = {
      "cache.get": { handle: "h1" },
      "cache.put": { handle: "h1", bytesBase64: "AQID" },
      "cache.evict": { handle: "h1" },
      "storage.getString": { key: "k1" },
      "storage.setString": { key: "k1", value: "v1" },
      "storage.remove": { key: "k1" },
      "hostUI.setColorScheme": { pref: "dark" },
      "hostUI.copyToClipboard": { text: "hi" },
      "hostUI.notify": { title: "t", body: "b" },
      "link.send": { frame: new Uint8Array([5, 0, 0, 0, 0]) },
      "link.onFrame": {},
      "secureStorage.hasKey": { key: "API_KEY" },
      "secureStorage.setSecret": { key: "API_KEY", value: "sec" },
      "secureStorage.deleteSecret": { key: "API_KEY" },
      "trust.publicKey": {},
      "trust.authorize": {
        prompt: {
          approvalId: "a1",
          challengeHash: "ch1",
          nonce: "n1",
          riskLevel: "high",
          textKeyIndex: 0,
          textArgs: [],
          targetResource: "res",
          impactScope: "scope",
          allowRememberForProject: true,
          expiresAtUnix: 100,
        },
      },
      "file.pickDirectory": {},
      "file.openInHost": { path: "/tmp" },
      "computerUse.status": {},
      "computerUse.setEnabled": { enabled: true },
      "computerUse.requestPermissions": {},
    };

    expect(NATIVE_SPEC_METHODS).toHaveLength(21);
    for (const method of NATIVE_SPEC_METHODS) {
      const parsed = parseNativeInvokeEnvelope({ method, args: sampleArgs[method] });
      expect(parsed.method).toBe(method);
    }
    expect(() => parseNativeInvokeEnvelope({ method: "secureStorage.getSecret" })).toThrow();
  });

  it("persists daemon-emitted secrets without echoing back to sidecar sync listeners", () => {
    const cipher = createMockCipher();
    const vault = new SecretCustodyVault(vaultDir, cipher);
    const syncEvents: { setMap: Record<string, string>; deleteKeys: readonly string[] }[] = [];
    vault.onSync((setMap, deleteKeys) => syncEvents.push({ setMap, deleteKeys }));

    const parsed = parsePersistSecretsLine(
      JSON.stringify({
        op: "secrets.persist",
        set: { "solir.connector.cluster.c1.credential": "dev-tok-123" },
        delete: [],
      })
    );
    expect(parsed).toEqual({
      setMap: { "solir.connector.cluster.c1.credential": "dev-tok-123" },
      deleteKeys: [],
    });
    expect(parsePersistSecretsLine(JSON.stringify({ op: "other", set: { a: "b" } }))).toBeNull();

    if (parsed !== null) {
      vault.persistFromDaemon(parsed.setMap, parsed.deleteKeys);
    }
    expect(vault.hasKey("solir.connector.cluster.c1.credential")).toBe(true);
    expect(syncEvents).toHaveLength(0);

    const reloaded = new SecretCustodyVault(vaultDir, cipher);
    expect(reloaded.exportAllForSidecar()).toEqual({
      "solir.connector.cluster.c1.credential": "dev-tok-123",
    });

    vault.persistFromDaemon({}, ["solir.connector.cluster.c1.credential"]);
    expect(vault.hasKey("solir.connector.cluster.c1.credential")).toBe(false);
    expect(syncEvents).toHaveLength(0);
  });
});
