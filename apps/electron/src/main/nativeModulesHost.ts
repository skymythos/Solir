import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { clipboard, dialog, nativeTheme, Notification, shell, type BrowserWindow } from "electron";
import type { ThemePreference } from "@solir/native-spec";
import type { ComputerUseHostManager } from "./computerUseHost";
import {
  openPathInHostApp,
  type HostAppExecFileFn,
  type HostAppShellOpenFn,
} from "./hostAppLauncher";
import type { ParsedNativeCommand } from "./ipcParsers";
import type { RendererSecretSurface } from "./secretCustody";
import type { ElectronTrustSigner } from "./trustSigner";
import type { UdsBinaryBridge } from "./udsBridge";

export interface NativeModulesHostDeps {
  readonly userDataDir: string;
  readonly secrets: RendererSecretSurface;
  readonly trust: ElectronTrustSigner;
  readonly udsBridge: UdsBinaryBridge;
  readonly computerUse: ComputerUseHostManager;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly onColorSchemeChanged?: (pref: ThemePreference) => void;
  readonly hostAppExecFile?: HostAppExecFileFn;
  readonly hostAppShellOpen?: HostAppShellOpenFn;
  readonly hostPlatform?: NodeJS.Platform;
}

function hashHandle(handle: string): string {
  return crypto.createHash("sha256").update(handle).digest("hex");
}

function readJsonRecord(kvPath: string): Record<string, unknown> | null {
  if (!fs.existsSync(kvPath)) return null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(kvPath, "utf8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    return raw as Record<string, unknown>;
  } catch {
    return null;
  }
}

function loadKvStore(kvPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const record = readJsonRecord(kvPath);
  if (record === null) return map;
  for (const [k, v] of Object.entries(record)) {
    if (typeof v === "string") {
      map.set(k, v);
    }
  }
  return map;
}

function persistKvStore(kvPath: string, kv: Map<string, string>): void {
  fs.mkdirSync(path.dirname(kvPath), { recursive: true, mode: 0o700 });
  const obj: Record<string, string> = {};
  for (const [k, v] of kv.entries()) {
    obj[k] = v;
  }
  fs.writeFileSync(kvPath, JSON.stringify(obj), { mode: 0o600, encoding: "utf8" });
}

export class NativeModulesHost {
  private readonly deps: NativeModulesHostDeps;
  private readonly cacheDir: string;
  private readonly kvPath: string;
  private readonly kv: Map<string, string>;

  constructor(deps: NativeModulesHostDeps) {
    this.deps = deps;
    this.cacheDir = path.join(deps.userDataDir, "blob-cache");
    this.kvPath = path.join(deps.userDataDir, "kv-store.json");
    fs.mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    this.kv = loadKvStore(this.kvPath);
  }

  async dispatch(command: ParsedNativeCommand): Promise<unknown> {
    if (command.method.startsWith("cache.")) {
      return this.dispatchCache(command);
    }
    if (command.method.startsWith("storage.")) {
      return this.dispatchStorage(command);
    }
    if (command.method.startsWith("hostUI.")) {
      return this.dispatchHostUI(command);
    }
    if (command.method.startsWith("link.")) {
      return this.dispatchLink(command);
    }
    if (command.method.startsWith("secureStorage.")) {
      return this.dispatchSecureStorage(command);
    }
    if (command.method.startsWith("trust.")) {
      return this.dispatchTrust(command);
    }
    if (command.method.startsWith("file.")) {
      return this.dispatchFile(command);
    }
    return this.dispatchComputerUse(command);
  }

  private async dispatchCache(command: ParsedNativeCommand): Promise<unknown> {
    if (command.method === "cache.get") {
      const target = path.join(this.cacheDir, hashHandle(command.handle));
      if (!fs.existsSync(target)) {
        return { bytesBase64: null };
      }
      const data = await fs.promises.readFile(target);
      return { bytesBase64: data.toString("base64") };
    }
    if (command.method === "cache.put") {
      const target = path.join(this.cacheDir, hashHandle(command.handle));
      await fs.promises.writeFile(target, command.bytes, { mode: 0o600 });
      return { ok: true };
    }
    if (command.method === "cache.evict") {
      const target = path.join(this.cacheDir, hashHandle(command.handle));
      await fs.promises.rm(target, { force: true });
      return { ok: true };
    }
    return { ok: false };
  }

  private dispatchStorage(command: ParsedNativeCommand): unknown {
    if (command.method === "storage.getString") {
      return { value: this.kv.get(command.key) ?? null };
    }
    if (command.method === "storage.setString") {
      this.kv.set(command.key, command.value);
      persistKvStore(this.kvPath, this.kv);
      return { ok: true };
    }
    if (command.method === "storage.remove") {
      this.kv.delete(command.key);
      persistKvStore(this.kvPath, this.kv);
      return { ok: true };
    }
    return { ok: false };
  }

  private dispatchHostUI(command: ParsedNativeCommand): unknown {
    if (command.method === "hostUI.setColorScheme") {
      nativeTheme.themeSource = command.pref;
      this.deps.onColorSchemeChanged?.(command.pref);
      return { ok: true };
    }
    if (command.method === "hostUI.copyToClipboard") {
      clipboard.writeText(command.text);
      return { ok: true };
    }
    if (command.method === "hostUI.notify") {
      if (Notification.isSupported()) {
        const note = new Notification({ title: command.title, body: command.body });
        note.show();
      }
      return { ok: true };
    }
    return { ok: false };
  }

  private dispatchLink(command: ParsedNativeCommand): unknown {
    if (command.method === "link.send") {
      this.deps.udsBridge.sendFrame(command.frame);
      return { ok: true };
    }
    if (command.method === "link.onFrame") {
      return { ok: true };
    }
    return { ok: false };
  }

  private dispatchSecureStorage(command: ParsedNativeCommand): unknown {
    if (command.method === "secureStorage.hasKey") {
      return { exists: this.deps.secrets.hasKey(command.key) };
    }
    if (command.method === "secureStorage.setSecret") {
      this.deps.secrets.setSecret(command.key, command.value);
      return { ok: true };
    }
    if (command.method === "secureStorage.deleteSecret") {
      this.deps.secrets.deleteSecret(command.key);
      return { ok: true };
    }
    return { ok: false };
  }

  private async dispatchTrust(command: ParsedNativeCommand): Promise<unknown> {
    if (command.method === "trust.publicKey") {
      return { publicKeyHex: this.deps.trust.publicKeyHex };
    }
    if (command.method === "trust.authorize") {
      return this.deps.trust.authorize(command.prompt);
    }
    return { ok: false };
  }

  private async dispatchFile(command: ParsedNativeCommand): Promise<unknown> {
    if (command.method === "file.pickDirectory") {
      const win = this.deps.getMainWindow();
      const opts: Electron.OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] };
      const res = await this.openDirectoryDialog(win, opts);
      if (res.canceled || res.filePaths.length === 0) {
        return { path: null };
      }
      return { path: res.filePaths[0] ?? null };
    }
    if (command.method === "file.openInHost") {
      await openPathInHostApp(command.path, command.app, {
        execFile: this.deps.hostAppExecFile,
        openPath: this.deps.hostAppShellOpen ?? ((target) => shell.openPath(target)),
        platform: this.deps.hostPlatform,
      });
      return { ok: true };
    }
    return { ok: false };
  }

  private async dispatchComputerUse(command: ParsedNativeCommand): Promise<unknown> {
    if (command.method === "computerUse.status") {
      return this.deps.computerUse.status();
    }
    if (command.method === "computerUse.setEnabled") {
      return this.deps.computerUse.setEnabled(command.enabled);
    }
    if (command.method === "computerUse.requestPermissions") {
      return this.deps.computerUse.requestPermissions();
    }
    return { ok: false };
  }

  private openDirectoryDialog(
    win: BrowserWindow | null,
    options: Electron.OpenDialogOptions
  ): Promise<Electron.OpenDialogReturnValue> {
    if (win !== null && !win.isDestroyed()) {
      return dialog.showOpenDialog(win, options);
    }
    return dialog.showOpenDialog(options);
  }
}
