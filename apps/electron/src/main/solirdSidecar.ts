import { spawn, type ChildProcessByStdio } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

export interface SolirdReadyBanner {
  readonly ready: boolean;
  readonly socket: string;
  readonly epoch: number;
  readonly daemonPubKey: string;
}

export interface ComputerUseSyncPayload {
  readonly active: boolean;
  readonly socketPath: string;
  readonly binaryPath: string;
  readonly hostBundleId: string;
}

export interface SolirdSidecarOptions {
  readonly devicePubKey: string;
  readonly hostName: string;
  readonly initialSecrets: Record<string, string>;
  readonly resourcesPath?: string;
  readonly repoRoot?: string;
  readonly socketDir?: string;
  readonly readyTimeoutMs?: number;
}

type SidecarProcess = ChildProcessByStdio<Writable, Readable, null>;

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveSolirdBinaryPath(resourcesPath?: string, repoRoot?: string): string | null {
  const candidates: string[] = [];
  const envBin = process.env.SOLIRD_BIN?.trim();
  if (envBin) {
    candidates.push(envBin);
  }
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "bin", "solird"));
    candidates.push(path.join(resourcesPath, "solird"));
  }
  const cwd = process.cwd();
  candidates.push(path.join(cwd, "bin", "solird"));
  candidates.push(path.resolve(cwd, "..", "..", "bin", "solird"));
  if (repoRoot) {
    candidates.push(path.join(repoRoot, "bin", "solird"));
  }
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

export function parseReadyBannerLine(line: string): SolirdReadyBanner | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.ready !== true || typeof parsed.socket !== "string" || !parsed.socket) {
    return null;
  }
  let epoch = 0;
  if (typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch)) {
    epoch = parsed.epoch;
  }
  let daemonPubKey = "";
  if (typeof parsed.daemonPubKey === "string") {
    daemonPubKey = parsed.daemonPubKey;
  }
  return {
    ready: true,
    socket: parsed.socket,
    epoch,
    daemonPubKey,
  };
}

function readFirstReadyBanner(proc: SidecarProcess, timeoutMs: number): Promise<SolirdReadyBanner> {
  return new Promise<SolirdReadyBanner>((resolve, reject) => {
    let buffer = "";
    let settled = false;

    const finish = (err: Error | null, banner?: SolirdReadyBanner): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.stdout.off("data", onData);
      proc.off("exit", onExit);
      proc.off("error", onError);
      if (err) {
        reject(err);
        return;
      }
      if (banner) {
        resolve(banner);
      }
    };

    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const banner = parseReadyBannerLine(line);
        if (banner !== null) {
          finish(null, banner);
          return;
        }
      }
    };

    const onExit = (code: number | null): void => {
      finish(new Error(`solird exited before ready banner (code=${String(code)})`));
    };

    const onError = (err: Error): void => {
      finish(err);
    };

    const timer = setTimeout(() => {
      finish(new Error(`solird ready banner timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", onData);
    proc.once("exit", onExit);
    proc.once("error", onError);
  });
}

export class SolirdSidecar {
  readonly socketPath: string;
  readonly bootSecret: string;
  private proc: SidecarProcess | null = null;
  private banner: SolirdReadyBanner | null = null;

  constructor(socketDir: string = os.tmpdir()) {
    const suffix = crypto.randomBytes(6).toString("hex");
    this.socketPath = path.join(socketDir, `solir-${process.pid}-${suffix}.sock`);
    this.bootSecret = crypto.randomBytes(32).toString("hex");
  }

  get readyBanner(): SolirdReadyBanner | null {
    return this.banner;
  }

  async start(options: SolirdSidecarOptions): Promise<SolirdReadyBanner> {
    const binPath = resolveSolirdBinaryPath(options.resourcesPath, options.repoRoot);
    if (binPath === null) {
      throw new Error("solird binary not found (set SOLIRD_BIN or build bin/solird)");
    }
    fs.mkdirSync(path.dirname(this.socketPath), { recursive: true, mode: 0o700 });
    this.removeSocketFile();

    const proc = spawn(binPath, ["--socket", this.socketPath, "--handshake-stdin"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.proc = proc;

    const handshake = {
      protocol_version: 1,
      session_token: this.bootSecret,
      bootSecret: this.bootSecret,
      devicePubKey: options.devicePubKey,
      hostName: options.hostName,
      secrets: options.initialSecrets,
    };
    const readyPromise = readFirstReadyBanner(proc, options.readyTimeoutMs ?? 5000);
    proc.stdin.write(`${JSON.stringify(handshake)}\n`);
    this.banner = await readyPromise;
    return this.banner;
  }

  syncSecrets(setMap: Record<string, string>, deleteKeys: readonly string[]): void {
    this.writeControlMessage({
      op: "secrets.sync",
      set: setMap,
      delete: deleteKeys,
    });
  }

  syncComputerUse(payload: ComputerUseSyncPayload): void {
    this.writeControlMessage({
      op: "computer_use.sync",
      computerUse: payload,
    });
  }

  async stop(waitTimeoutMs: number = 2500): Promise<void> {
    const proc = this.proc;
    this.proc = null;
    if (proc === null) {
      this.removeSocketFile();
      return;
    }
    const exitPromise = this.waitForExit(proc, waitTimeoutMs);
    this.closeStdin(proc);
    await exitPromise;
    this.removeSocketFile();
  }

  private writeControlMessage(payload: Record<string, unknown>): void {
    const proc = this.proc;
    if (proc === null || proc.stdin.destroyed || !proc.stdin.writable) {
      return;
    }
    proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private closeStdin(proc: SidecarProcess): void {
    if (!proc.stdin.destroyed) {
      proc.stdin.end();
    }
  }

  private waitForExit(proc: SidecarProcess, timeoutMs: number): Promise<void> {
    if (proc.exitCode !== null || proc.killed) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        proc.kill("SIGTERM");
        finish();
      }, timeoutMs);
      proc.once("exit", finish);
    });
  }

  private removeSocketFile(): void {
    try {
      fs.unlinkSync(this.socketPath);
    } catch {
      return;
    }
  }
}
