import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SecretCipherAdapter {
  isAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
}

export interface SecretSyncListener {
  (setMap: Record<string, string>, deleteKeys: readonly string[]): void;
}

export interface RendererSecretSurface {
  hasKey(key: string): boolean;
  setSecret(key: string, value: string): void;
  deleteSecret(key: string): void;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function normalizeSecretKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!key) {
    throw new Error("Secret key must be non-empty");
  }
  return key;
}

export function atomicWriteFile0600(filePath: string, data: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.tmp-${crypto.randomBytes(8).toString("hex")}`);
  fs.writeFileSync(tmpPath, data, { mode: 0o600, encoding: "utf8" });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
}

export class SecretCustodyVault {
  private readonly vaultPath: string;
  private readonly cipher: SecretCipherAdapter;
  private readonly encryptedEntries = new Map<string, string>();
  private readonly listeners = new Set<SecretSyncListener>();

  constructor(vaultDir: string, cipher: SecretCipherAdapter) {
    this.vaultPath = path.join(vaultDir, "secrets.enc.json");
    this.cipher = cipher;
    this.loadFromDisk();
  }

  onSync(listener: SecretSyncListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  createRendererSurface(): RendererSecretSurface {
    return Object.freeze({
      hasKey: (key: string) => this.hasKey(key),
      setSecret: (key: string, value: string) => this.setSecret(key, value),
      deleteSecret: (key: string) => this.deleteSecret(key),
    });
  }

  hasKey(rawKey: string): boolean {
    const key = rawKey.trim();
    if (!key) return false;
    return this.encryptedEntries.has(key);
  }

  setSecret(rawKey: string, value: string): void {
    const key = normalizeSecretKey(rawKey);
    if (!this.cipher.isAvailable()) {
      throw new Error("OS keychain encryption is unavailable");
    }
    const encrypted = this.cipher.encryptString(value).toString("base64");
    this.encryptedEntries.set(key, encrypted);
    this.persistToDisk();
    this.notifyListeners({ [key]: value }, []);
  }

  deleteSecret(rawKey: string): void {
    const key = normalizeSecretKey(rawKey);
    if (!this.encryptedEntries.delete(key)) {
      return;
    }
    this.persistToDisk();
    this.notifyListeners({}, [key]);
  }

  persistFromDaemon(setMap: Record<string, string>, deleteKeys: readonly string[]): void {
    if (!this.cipher.isAvailable()) {
      return;
    }
    let mutated = false;
    for (const [rawKey, value] of Object.entries(setMap)) {
      const key = rawKey.trim();
      if (!key || typeof value !== "string" || value.length === 0) {
        continue;
      }
      this.encryptedEntries.set(key, this.cipher.encryptString(value).toString("base64"));
      mutated = true;
    }
    for (const rawKey of deleteKeys) {
      const key = rawKey.trim();
      if (key && this.encryptedEntries.delete(key)) {
        mutated = true;
      }
    }
    if (mutated) {
      this.persistToDisk();
    }
  }

  exportAllForSidecar(): Record<string, string> {
    if (!this.cipher.isAvailable()) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, b64] of this.encryptedEntries.entries()) {
      const plaintext = this.tryDecryptEntry(b64);
      if (plaintext !== null) {
        out[key] = plaintext;
      }
    }
    return out;
  }

  private tryDecryptEntry(b64: string): string | null {
    try {
      return this.cipher.decryptString(Buffer.from(b64, "base64"));
    } catch {
      return null;
    }
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.vaultPath)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.vaultPath, "utf8"));
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    for (const [key, value] of Object.entries(parsed)) {
      if (key.trim() && typeof value === "string" && value.length > 0) {
        this.encryptedEntries.set(key, value);
      }
    }
  }

  private persistToDisk(): void {
    const serialized: Record<string, string> = {};
    for (const [key, value] of this.encryptedEntries.entries()) {
      serialized[key] = value;
    }
    atomicWriteFile0600(this.vaultPath, JSON.stringify(serialized, null, 2));
  }

  private notifyListeners(setMap: Record<string, string>, deleteKeys: readonly string[]): void {
    for (const listener of this.listeners) {
      listener(setMap, deleteKeys);
    }
  }
}
