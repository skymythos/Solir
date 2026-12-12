import { execFile } from "node:child_process";
import { desktopCapturer } from "electron";
import type {
  AppshotCaptureMode,
  AppshotCapturePayload,
  AppshotCaptureRequest,
} from "../shared/bridgeContract";

export const APPSHOT_AX_TREE_MAX_BYTES = 4096;
export const APPSHOT_AX_TREE_TIMEOUT_MS = 3000;

const AX_TREE_FALLBACK_UNGRANTED =
  "Accessibility tree unavailable (grant Accessibility permission to Solir in macOS System Settings).";
const AX_TREE_NON_MACOS_NOTE = "Accessibility tree capture is only available on macOS.";

const MACOS_AX_TREE_SCRIPT = [
  "on run argv",
  '  tell application "System Events"',
  "    set targetProc to first application process whose frontmost is true",
  "    if (count of argv) > 0 then",
  "      set wanted to item 1 of argv",
  '      if wanted is not "" then',
  "        repeat with p in application processes",
  "          if (name of p) contains wanted then",
  "            set targetProc to p",
  "            exit repeat",
  "          end if",
  "        end repeat",
  "      end if",
  "    end if",
  '    set outText to "app: " & (name of targetProc)',
  "    try",
  "      set win to front window of targetProc",
  '      set outText to outText & linefeed & "window: " & (name of win)',
  "      set idx to 0",
  "      repeat with el in (UI elements of win)",
  "        set idx to idx + 1",
  "        if idx > 40 then exit repeat",
  "        set r to role of el",
  '        set n to ""',
  "        try",
  "          set n to title of el",
  "        end try",
  '        if n is "" then',
  "          try",
  "            set n to description of el",
  "          end try",
  "        end if",
  '        set outText to outText & linefeed & "- " & r & ": " & n',
  "      end repeat",
  "    end try",
  "    return outText",
  "  end tell",
  "end run",
].join("\n");

export interface AppshotWindowSource {
  readonly name: string;
  readonly thumbnailDataUrl: string;
}

export interface AppshotCaptureDeps {
  readonly platform?: NodeJS.Platform;
  readonly getWindowSources?: () => Promise<readonly AppshotWindowSource[]>;
  readonly readMacAxTree?: (targetTitle?: string) => Promise<string>;
  readonly now?: () => number;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function parseAppshotMode(raw: unknown): AppshotCaptureMode {
  if (raw === "screenshot" || raw === "ax_tree" || raw === "both") {
    return raw;
  }
  throw new Error("Invalid appshot capture mode");
}

export function parseAppshotRequest(raw: unknown): AppshotCaptureRequest {
  if (!isRecord(raw)) {
    throw new Error("Invalid appshot capture request");
  }
  const mode = parseAppshotMode(raw.mode);
  if (typeof raw.targetTitle === "string" && raw.targetTitle.trim().length > 0) {
    return { mode, targetTitle: raw.targetTitle.trim() };
  }
  return { mode };
}

export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  return buf.subarray(0, maxBytes).toString("utf8");
}

function selectMatchingSource(
  sources: readonly AppshotWindowSource[],
  targetTitle?: string
): AppshotWindowSource | null {
  if (sources.length === 0) return null;
  if (targetTitle && targetTitle.trim().length > 0) {
    const needle = targetTitle.trim().toLowerCase();
    const matched = sources.find((src) => src.name.toLowerCase().includes(needle));
    if (matched) return matched;
  }
  return sources[0] ?? null;
}

async function defaultGetWindowSources(): Promise<readonly AppshotWindowSource[]> {
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: 1280, height: 800 },
  });
  return sources.map((src) => ({
    name: src.name,
    thumbnailDataUrl: src.thumbnail.toDataURL(),
  }));
}

function defaultReadMacAxTree(targetTitle?: string): Promise<string> {
  const args = ["-e", MACOS_AX_TREE_SCRIPT, "--", targetTitle ?? ""];
  return new Promise<string>((resolve) => {
    execFile(
      "osascript",
      args,
      { timeout: APPSHOT_AX_TREE_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve(AX_TREE_FALLBACK_UNGRANTED);
          return;
        }
        const trimmed = stdout.trim();
        if (!trimmed) {
          resolve(AX_TREE_FALLBACK_UNGRANTED);
          return;
        }
        resolve(truncateUtf8Bytes(trimmed, APPSHOT_AX_TREE_MAX_BYTES));
      }
    );
  });
}

async function captureWindowScreenshot(
  targetTitle: string | undefined,
  getSources: () => Promise<readonly AppshotWindowSource[]>
): Promise<{
  readonly windowTitle: string;
  readonly screenshotDataUrl: string | null;
  readonly error?: string;
}> {
  try {
    const sources = await getSources();
    const picked = selectMatchingSource(sources, targetTitle);
    if (picked === null) {
      return { windowTitle: targetTitle ?? "", screenshotDataUrl: null, error: "No window found" };
    }
    return { windowTitle: picked.name, screenshotDataUrl: picked.thumbnailDataUrl };
  } catch (err) {
    return {
      windowTitle: targetTitle ?? "",
      screenshotDataUrl: null,
      error: String(err),
    };
  }
}

async function captureAxTreeSummary(
  platform: NodeJS.Platform,
  targetTitle: string | undefined,
  reader: (title?: string) => Promise<string>
): Promise<string> {
  if (platform !== "darwin") {
    return AX_TREE_NON_MACOS_NOTE;
  }
  try {
    const raw = await reader(targetTitle);
    const trimmed = raw.trim();
    if (!trimmed) return AX_TREE_FALLBACK_UNGRANTED;
    return truncateUtf8Bytes(trimmed, APPSHOT_AX_TREE_MAX_BYTES);
  } catch {
    return AX_TREE_FALLBACK_UNGRANTED;
  }
}

async function resolveAppshotScreenshot(
  request: AppshotCaptureRequest,
  deps: AppshotCaptureDeps
): Promise<{
  readonly windowTitle: string;
  readonly screenshotDataUrl: string | null;
  readonly error?: string;
}> {
  if (request.mode === "ax_tree") {
    return { windowTitle: request.targetTitle ?? "", screenshotDataUrl: null };
  }
  const getSources = deps.getWindowSources ?? defaultGetWindowSources;
  return captureWindowScreenshot(request.targetTitle, getSources);
}

async function resolveAppshotAxTree(
  request: AppshotCaptureRequest,
  deps: AppshotCaptureDeps
): Promise<string | null> {
  if (request.mode === "screenshot") return null;
  const platform = deps.platform ?? process.platform;
  const reader = deps.readMacAxTree ?? defaultReadMacAxTree;
  return captureAxTreeSummary(platform, request.targetTitle, reader);
}

export async function captureAppshot(
  request: AppshotCaptureRequest,
  deps: AppshotCaptureDeps = {}
): Promise<AppshotCapturePayload> {
  const now = deps.now ?? Date.now;
  const shot = await resolveAppshotScreenshot(request, deps);
  const axTreeSummary = await resolveAppshotAxTree(request, deps);
  const hasOutput = shot.screenshotDataUrl !== null || axTreeSummary !== null;
  const base: AppshotCapturePayload = {
    ok: shot.error === undefined && hasOutput,
    mode: request.mode,
    windowTitle: shot.windowTitle,
    screenshotDataUrl: shot.screenshotDataUrl,
    axTreeSummary,
    capturedAtUnixMs: now(),
    localOnlyGuaranteed: true,
  };
  if (shot.error !== undefined) return { ...base, error: shot.error };
  return base;
}
