import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  DictationDictEntry,
  OfflineDictationEngineKind,
  OfflineDictationResult,
  OfflineDictationStatus,
} from "../shared/bridgeContract";
import { atomicWriteFile0600 } from "./secretCustody";
import { resolveSolirSpeechBinary, runAppleSpeechTranscribe } from "./liveDictationSession";

const MAX_DICTIONARY_ENTRIES = 500;
const WHISPER_TIMEOUT_MS = 15000;
const WHISPER_BINARIES = ["whisper-cli", "whisper"] as const;

export const DEFAULT_ENGINEERING_DICTIONARY: readonly DictationDictEntry[] = Object.freeze([
  { spoken: "so leer", replacement: "Solir" },
  { spoken: "proto buf", replacement: "Protobuf" },
  { spoken: "work tree", replacement: "worktree" },
  { spoken: "clef", replacement: "Clef" },
]);

export interface DetectedDictationEngine {
  readonly available: boolean;
  readonly engine: OfflineDictationEngineKind;
  readonly binaryPath: string | null;
}

export interface DictationEngineDeps {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly findBinary?: (names: readonly string[]) => string | null;
}

export interface TranscribeLocalDeps extends DictationEngineDeps {
  readonly runWhisper?: (binaryPath: string, wavPath: string) => Promise<string>;
  readonly runAppleSpeech?: (binaryPath: string, wavPath: string) => Promise<string>;
}

export interface OfflineDictationServiceOptions extends TranscribeLocalDeps {
  readonly solirHome?: string;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveSolirHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SOLIR_HOME?.trim();
  if (override) return override;
  return path.join(os.homedir(), ".solir");
}

function findExecutableInDirs(name: string, dirs: readonly string[]): string | null {
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function defaultFindBinary(names: readonly string[], env: NodeJS.ProcessEnv): string | null {
  const pathDirs = (env.PATH ?? "").split(path.delimiter).filter((dir) => dir.length > 0);
  const dirs = [...pathDirs, "/opt/homebrew/bin", "/usr/local/bin"];
  for (const name of names) {
    const found = findExecutableInDirs(name, dirs);
    if (found !== null) return found;
  }
  return null;
}

export function detectLocalDictationEngine(
  deps: DictationEngineDeps = {}
): DetectedDictationEngine {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  let whisperPath: string | null = null;
  if (deps.findBinary) {
    whisperPath = deps.findBinary(WHISPER_BINARIES);
  } else {
    whisperPath = defaultFindBinary(WHISPER_BINARIES, env);
  }
  if (whisperPath !== null && whisperPath.length > 0) {
    return { available: true, engine: "whisper-local", binaryPath: whisperPath };
  }
  if (platform === "darwin") {
    return {
      available: true,
      engine: "apple-sf-speech",
      binaryPath: resolveSolirSpeechBinary(env),
    };
  }
  return { available: false, engine: "dictionary-only", binaryPath: null };
}

function parseSingleDictEntry(item: unknown): DictationDictEntry | null {
  if (!isRecord(item)) return null;
  if (typeof item.spoken !== "string" || typeof item.replacement !== "string") return null;
  const spoken = item.spoken.trim();
  const replacement = item.replacement.trim();
  if (!spoken || !replacement) return null;
  return { spoken, replacement };
}

export function parseDictationDictionary(raw: unknown): readonly DictationDictEntry[] {
  if (!Array.isArray(raw)) throw new Error("Invalid dictation dictionary array");
  const seen = new Set<string>();
  const out: DictationDictEntry[] = [];
  for (const item of raw) {
    const parsed = parseSingleDictEntry(item);
    if (parsed === null) continue;
    const key = parsed.spoken.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
    if (out.length >= MAX_DICTIONARY_ENTRIES) break;
  }
  return out;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildWordBoundaryPattern(spoken: string): RegExp {
  const body = spoken.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
  return new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`, "gi");
}

export function applyEngineeringDictionary(
  rawText: string,
  entries: readonly DictationDictEntry[]
): { readonly text: string; readonly substitutionsApplied: number } {
  if (!rawText || entries.length === 0) return { text: rawText, substitutionsApplied: 0 };
  const sorted = entries.toSorted((a, b) => b.spoken.length - a.spoken.length);
  let text = rawText;
  let substitutionsApplied = 0;
  for (const entry of sorted) {
    const spoken = entry.spoken.trim();
    const replacement = entry.replacement.trim();
    if (!spoken || !replacement) continue;
    text = text.replace(buildWordBoundaryPattern(spoken), () => {
      substitutionsApplied += 1;
      return replacement;
    });
  }
  return { text, substitutionsApplied };
}

function defaultRunWhisper(binaryPath: string, wavPath: string): Promise<string> {
  return new Promise<string>((resolve) => {
    execFile(
      binaryPath,
      ["-f", wavPath, "--no-timestamps"],
      { timeout: WHISPER_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve("");
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

function isLocalWavFile(candidate: string): boolean {
  if (!candidate.toLowerCase().endsWith(".wav")) return false;
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export async function transcribeLocal(
  input: string,
  dictionary: readonly DictationDictEntry[],
  deps: TranscribeLocalDeps = {}
): Promise<OfflineDictationResult> {
  const detected = detectLocalDictationEngine(deps);
  let rawText = input.trim();
  if (rawText.length > 0 && detected.binaryPath !== null && isLocalWavFile(rawText)) {
    let runner = deps.runWhisper ?? defaultRunWhisper;
    if (detected.engine === "apple-sf-speech") {
      runner = deps.runAppleSpeech ?? runAppleSpeechTranscribe;
    }
    const decoded = await runner(detected.binaryPath, rawText);
    if (decoded.trim().length > 0) rawText = decoded.trim();
  }
  const applied = applyEngineeringDictionary(rawText, dictionary);
  return {
    rawText,
    text: applied.text,
    engine: detected.engine,
    substitutionsApplied: applied.substitutionsApplied,
    offlineGuaranteed: true,
    cloudUploadBlocked: true,
  };
}

export class OfflineDictationService {
  readonly dictionaryPath: string;
  private readonly deps: TranscribeLocalDeps;
  private entries: readonly DictationDictEntry[];
  constructor(options: OfflineDictationServiceOptions = {}) {
    const solirHome = options.solirHome ?? resolveSolirHomeDir(options.env);
    this.dictionaryPath = path.join(solirHome, "meta", "dictation_dictionary.json");
    this.deps = {
      platform: options.platform,
      env: options.env,
      findBinary: options.findBinary,
      runWhisper: options.runWhisper,
    };
    this.entries = this.loadDictionaryFromDisk();
  }
  getDictionary(): readonly DictationDictEntry[] {
    return this.entries;
  }
  setDictionary(entries: readonly DictationDictEntry[]): readonly DictationDictEntry[] {
    const normalized = parseDictationDictionary(entries);
    this.entries = normalized;
    atomicWriteFile0600(this.dictionaryPath, JSON.stringify(normalized, null, 2));
    return this.entries;
  }
  getStatus(): OfflineDictationStatus {
    return {
      ...detectLocalDictationEngine(this.deps),
      offlineGuaranteed: true,
      cloudUploadBlocked: true,
      dictionaryPath: this.dictionaryPath,
      dictionary: this.entries,
    };
  }
  transcribeLocal(textOrWavPath: string): Promise<OfflineDictationResult> {
    return transcribeLocal(textOrWavPath, this.entries, this.deps);
  }
  private loadDictionaryFromDisk(): readonly DictationDictEntry[] {
    if (!fs.existsSync(this.dictionaryPath)) return DEFAULT_ENGINEERING_DICTIONARY;
    try {
      return parseDictationDictionary(JSON.parse(fs.readFileSync(this.dictionaryPath, "utf8")));
    } catch {
      return DEFAULT_ENGINEERING_DICTIONARY;
    }
  }
}
