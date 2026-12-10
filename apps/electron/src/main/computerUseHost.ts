import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { shell, systemPreferences } from "electron";
import type { ComputerUseHostStatus } from "@solir/native-spec";
import type { ComputerUseSyncPayload } from "./solirdSidecar";

const HOST_BUNDLE_ID = "ai.solir.electron";

function isExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveCuaDriverBinary(resourcesPath?: string): string {
  const candidates: string[] = [];
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "bin", "cua-driver"));
    candidates.push(path.join(resourcesPath, "cua-driver"));
  }
  const envBin = process.env.CUA_DRIVER_PATH?.trim();
  if (envBin) {
    candidates.push(envBin);
  }
  const home = os.homedir();
  candidates.push(path.join(home, ".local", "bin", "cua-driver"));
  candidates.push("/usr/local/bin/cua-driver");
  candidates.push("/opt/homebrew/bin/cua-driver");
  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      return candidate;
    }
  }
  return "";
}

function readMacPermissions(): { accessibility: boolean; screenRecording: boolean } {
  if (process.platform !== "darwin") {
    return { accessibility: true, screenRecording: true };
  }
  const accessibility = systemPreferences.isTrustedAccessibilityClient(false);
  const screenRecording = systemPreferences.getMediaAccessStatus("screen") === "granted";
  return { accessibility, screenRecording };
}

function waitForSocket(
  socketPath: string,
  proc: ChildProcess,
  timeoutMs: number
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = (): void => {
      if (proc.exitCode !== null || proc.killed) {
        resolve(false);
        return;
      }
      if (fs.existsSync(socketPath)) {
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }
      setTimeout(poll, 40);
    };
    poll();
  });
}

export class ComputerUseHostManager {
  private readonly resourcesPath?: string;
  private readonly onSync: (payload: ComputerUseSyncPayload) => void;
  private proc: ChildProcess | null = null;
  private socketPath = "";
  private binaryPath = "";
  private lastError = "";

  constructor(onSync: (payload: ComputerUseSyncPayload) => void, resourcesPath?: string) {
    this.onSync = onSync;
    this.resourcesPath = resourcesPath;
  }

  status(): ComputerUseHostStatus {
    const resolvedBin = resolveCuaDriverBinary(this.resourcesPath);
    const perms = readMacPermissions();
    const isRunning = this.proc !== null && this.proc.exitCode === null && !this.proc.killed;
    const available = resolvedBin.length > 0;
    let attribution: ComputerUseHostStatus["attribution"] = "unavailable";
    if (available) {
      attribution = "host";
    }
    const base: ComputerUseHostStatus = {
      available,
      running: isRunning,
      accessibilityGranted: perms.accessibility,
      screenRecordingGranted: perms.screenRecording,
      requiresPermissions: process.platform === "darwin",
      attribution,
      binaryPath: resolvedBin,
      permissionMode: "standard",
    };
    if (this.lastError.length > 0) {
      return { ...base, error: this.lastError };
    }
    return base;
  }

  async setEnabled(enabled: boolean): Promise<ComputerUseHostStatus> {
    if (!enabled) {
      this.stop();
      this.onSync({
        active: false,
        socketPath: "",
        binaryPath: "",
        hostBundleId: HOST_BUNDLE_ID,
      });
      return this.status();
    }
    return this.startIfNeeded();
  }

  async requestPermissions(): Promise<ComputerUseHostStatus> {
    if (process.platform === "darwin") {
      const ax = systemPreferences.isTrustedAccessibilityClient(true);
      const sr = systemPreferences.getMediaAccessStatus("screen") === "granted";
      if (!sr) {
        await shell
          .openExternal(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
          )
          .catch(() => null);
      }
      if (!ax) {
        await shell
          .openExternal(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
          )
          .catch(() => null);
      }
    }
    return this.status();
  }

  stop(): void {
    const current = this.proc;
    const sock = this.socketPath;
    this.proc = null;
    this.socketPath = "";
    this.binaryPath = "";
    this.lastError = "";
    if (current !== null && current.exitCode === null && !current.killed) {
      current.kill("SIGTERM");
    }
    if (sock.length > 0) {
      try {
        fs.unlinkSync(sock);
      } catch {
        return;
      }
    }
  }

  private async startIfNeeded(): Promise<ComputerUseHostStatus> {
    if (this.proc !== null && this.proc.exitCode === null && !this.proc.killed) {
      this.onSync({
        active: true,
        socketPath: this.socketPath,
        binaryPath: this.binaryPath,
        hostBundleId: HOST_BUNDLE_ID,
      });
      return this.status();
    }
    const bin = resolveCuaDriverBinary(this.resourcesPath);
    if (bin.length === 0) {
      this.lastError = "cua-driver binary not found in bundle or PATH";
      this.onSync({
        active: false,
        socketPath: "",
        binaryPath: "",
        hostBundleId: HOST_BUNDLE_ID,
      });
      return this.status();
    }
    const nextSock = path.join(os.tmpdir(), `solir-cua-${process.pid}-${Date.now()}.sock`);
    const proc = spawn(
      bin,
      [
        "serve",
        "--embedded",
        "--permission-mode",
        "standard",
        "--host-bundle-id",
        HOST_BUNDLE_ID,
        "--socket",
        nextSock,
      ],
      {
        stdio: "ignore",
        env: {
          ...process.env,
          CUA_DRIVER_EMBEDDED: "1",
          CUA_DRIVER_HOST_BUNDLE_ID: HOST_BUNDLE_ID,
          CUA_DRIVER_PERMISSION_MODE: "standard",
          CUA_DRIVER_DISABLE_SCREENCAPTURE: "1",
        },
      }
    );
    const ready = await waitForSocket(nextSock, proc, 4000);
    if (!ready) {
      proc.kill("SIGTERM");
      this.lastError = "cua-driver embedded daemon failed to bind socket";
      this.onSync({
        active: false,
        socketPath: "",
        binaryPath: "",
        hostBundleId: HOST_BUNDLE_ID,
      });
      return this.status();
    }
    this.proc = proc;
    this.socketPath = nextSock;
    this.binaryPath = bin;
    this.lastError = "";
    this.onSync({
      active: true,
      socketPath: nextSock,
      binaryPath: bin,
      hostBundleId: HOST_BUNDLE_ID,
    });
    return this.status();
  }
}
