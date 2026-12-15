import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  DictationDictEntry,
  LiveDictationEvent,
  LiveDictationStartResult,
} from "../shared/bridgeContract";

const APPLE_SPEECH_TIMEOUT_MS = 25000;

interface SpeechHelperEvent {
  readonly type?: string;
  readonly text?: string;
  readonly error?: string;
}

interface SpeechHelperTranscribeOutput {
  readonly ok?: boolean;
  readonly text?: string;
  readonly error?: string;
}

function isExecutableFile(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function resolveSolirSpeechBinary(
  env: NodeJS.ProcessEnv = process.env,
  resourcesPath?: string
): string | null {
  const override = env.SOLIR_SPEECH_BIN?.trim();
  if (override && isExecutableFile(override)) return override;
  const candidates: string[] = [];
  const resPath =
    resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resPath) {
    candidates.push(path.join(resPath, "bin", "solir-speech"));
  }
  candidates.push(
    path.resolve(__dirname, "../native/solir-speech"),
    path.resolve(process.cwd(), "apps/electron/dist/native/solir-speech"),
    path.resolve(process.cwd(), "dist/native/solir-speech")
  );
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function runAppleSpeechTranscribe(
  binaryPath: string,
  wavPath: string,
  locale?: string
): Promise<string> {
  const args = ["transcribe", "--wav", wavPath];
  if (locale && locale.trim()) {
    args.push("--locale", locale.trim());
  }
  return new Promise<string>((resolve) => {
    execFile(
      binaryPath,
      args,
      { timeout: APPLE_SPEECH_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (_err, stdout) => {
        const trimmed = stdout.trim();
        if (!trimmed) {
          resolve("");
          return;
        }
        try {
          const parsed = JSON.parse(trimmed) as SpeechHelperTranscribeOutput;
          if (parsed.ok && typeof parsed.text === "string") {
            resolve(parsed.text.trim());
            return;
          }
        } catch {
          resolve("");
          return;
        }
        resolve("");
      }
    );
  });
}

function parseHelperLine(
  line: string,
  applyDict: (raw: string) => string
): LiveDictationEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: SpeechHelperEvent;
  try {
    parsed = JSON.parse(trimmed) as SpeechHelperEvent;
  } catch {
    return null;
  }
  if (parsed.type === "ready") return { type: "ready" };
  if (parsed.type === "stopped") return { type: "stopped" };
  if (parsed.type === "error") {
    return { type: "error", error: parsed.error ?? "speech_helper_error" };
  }
  if (parsed.type === "partial" || parsed.type === "final") {
    let rawText = "";
    if (typeof parsed.text === "string") rawText = parsed.text;
    return { type: parsed.type, rawText, text: applyDict(rawText) };
  }
  return null;
}

export interface LiveDictationControllerDeps {
  readonly getDictionary: () => readonly DictationDictEntry[];
  readonly applyDictionary: (raw: string, entries: readonly DictationDictEntry[]) => string;
  readonly emitEvent: (event: LiveDictationEvent) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly resolveBinary?: () => string | null;
}

export class LiveDictationController {
  private readonly deps: LiveDictationControllerDeps;
  private activeProc: ChildProcessWithoutNullStreams | null = null;
  private lineBuffer = "";

  constructor(deps: LiveDictationControllerDeps) {
    this.deps = deps;
  }

  start(locale?: string): LiveDictationStartResult {
    this.stop();
    const finder = this.deps.resolveBinary ?? (() => resolveSolirSpeechBinary(this.deps.env));
    const binPath = finder();
    if (!binPath) {
      return { ok: false, engine: "dictionary-only", error: "solir_speech_not_found" };
    }
    const args = ["listen"];
    if (locale && locale.trim()) {
      args.push("--locale", locale.trim());
    }
    const proc = spawn(binPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.activeProc = proc;
    this.lineBuffer = "";

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => this.handleStdoutChunk(chunk));
    proc.on("error", (err) => {
      if (this.activeProc === proc) this.activeProc = null;
      this.deps.emitEvent({ type: "error", error: err.message });
    });
    proc.on("exit", () => {
      if (this.activeProc === proc) {
        this.activeProc = null;
        this.deps.emitEvent({ type: "stopped" });
      }
    });
    return { ok: true, engine: "apple-sf-speech" };
  }

  stop(): void {
    const proc = this.activeProc;
    if (!proc) return;
    this.activeProc = null;
    try {
      proc.stdin.end("stop\n");
    } catch {
      proc.kill("SIGTERM");
    }
    proc.kill("SIGTERM");
    this.deps.emitEvent({ type: "stopped" });
  }

  private handleStdoutChunk(chunk: string): void {
    this.lineBuffer += chunk;
    const lines = this.lineBuffer.split("\n");
    this.lineBuffer = lines.pop() ?? "";
    const entries = this.deps.getDictionary();
    const apply = (raw: string) => this.deps.applyDictionary(raw, entries);
    for (const line of lines) {
      const ev = parseHelperLine(line, apply);
      if (ev) this.deps.emitEvent(ev);
    }
  }
}
