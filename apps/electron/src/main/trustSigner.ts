import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ApprovalDecision, ApprovalGrantScope, ApprovalPrompt } from "@solir/native-spec";
import { atomicWriteFile0600, type SecretCipherAdapter } from "./secretCustody";

const ED25519_SPKI_PREFIX_LEN = 12;
const ED25519_RAW_PUBKEY_LEN = 32;
const FORBIDDEN_SIGN_CHARS = /[|\r\n\0]/;

export interface ApprovalAuthPromptAdapter {
  authorize(prompt: ApprovalPrompt): Promise<{
    readonly grantScope: ApprovalGrantScope;
    readonly actor: string;
  }>;
}

export function buildCanonicalApprovalMessage(
  challengeHash: string,
  nonce: string,
  grantScope: ApprovalGrantScope
): Buffer {
  const fields = [challengeHash, nonce, grantScope];
  for (const field of fields) {
    if (FORBIDDEN_SIGN_CHARS.test(field)) {
      throw new Error("Approval sign field contains forbidden delimiter or control character");
    }
  }
  const canonical = `solir.clef.approval.v1|${challengeHash.trim()}|${nonce.trim()}|${grantScope.trim().toLowerCase()}`;
  return Buffer.from(canonical, "utf8");
}

function extractRawEd25519PublicKeyHex(publicKey: crypto.KeyObject): string {
  const der = publicKey.export({ format: "der", type: "spki" });
  if (der.byteLength !== ED25519_SPKI_PREFIX_LEN + ED25519_RAW_PUBKEY_LEN) {
    throw new Error("Unexpected Ed25519 SPKI DER byte length");
  }
  return der.subarray(ED25519_SPKI_PREFIX_LEN).toString("hex");
}

export class ElectronTrustSigner {
  readonly publicKeyHex: string;
  private readonly privateKey: crypto.KeyObject;
  private readonly publicKey: crypto.KeyObject;
  private readonly authAdapter: ApprovalAuthPromptAdapter;

  constructor(
    vaultDir: string,
    cipher: SecretCipherAdapter,
    authAdapter: ApprovalAuthPromptAdapter
  ) {
    this.authAdapter = authAdapter;
    const keyPath = path.join(vaultDir, "device-ed25519.enc");
    const loaded = this.loadOrCreateKeypair(keyPath, cipher);
    this.privateKey = loaded.privateKey;
    this.publicKey = loaded.publicKey;
    this.publicKeyHex = extractRawEd25519PublicKeyHex(loaded.publicKey);
  }

  signApproval(challengeHash: string, nonce: string, grantScope: ApprovalGrantScope): string {
    const message = buildCanonicalApprovalMessage(challengeHash, nonce, grantScope);
    return crypto.sign(null, message, this.privateKey).toString("hex");
  }

  verifyApproval(
    challengeHash: string,
    nonce: string,
    grantScope: ApprovalGrantScope,
    signatureHex: string
  ): boolean {
    const message = buildCanonicalApprovalMessage(challengeHash, nonce, grantScope);
    const sig = Buffer.from(signatureHex, "hex");
    return crypto.verify(null, message, this.publicKey, sig);
  }

  async authorize(prompt: ApprovalPrompt): Promise<ApprovalDecision> {
    const decision = await this.authAdapter.authorize(prompt);
    const signatureHex = this.signApproval(prompt.challengeHash, prompt.nonce, decision.grantScope);
    return {
      grantScope: decision.grantScope,
      publicKeyHex: this.publicKeyHex,
      signatureHex,
      actor: decision.actor,
    };
  }

  private loadOrCreateKeypair(
    keyPath: string,
    cipher: SecretCipherAdapter
  ): { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject } {
    const restored = this.tryLoadKey(keyPath, cipher);
    if (restored !== null) {
      return restored;
    }
    const generated = crypto.generateKeyPairSync("ed25519");
    if (cipher.isAvailable()) {
      const pkcs8Pem = generated.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      const encryptedB64 = cipher.encryptString(pkcs8Pem).toString("base64");
      atomicWriteFile0600(keyPath, encryptedB64);
    }
    return generated;
  }

  private tryLoadKey(
    keyPath: string,
    cipher: SecretCipherAdapter
  ): { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject } | null {
    if (!cipher.isAvailable() || !fs.existsSync(keyPath)) {
      return null;
    }
    try {
      const b64 = fs.readFileSync(keyPath, "utf8").trim();
      if (!b64) return null;
      const pem = cipher.decryptString(Buffer.from(b64, "base64"));
      const privateKey = crypto.createPrivateKey(pem);
      const publicKey = crypto.createPublicKey(privateKey);
      return { privateKey, publicKey };
    } catch {
      return null;
    }
  }
}
