import type { BrowserSlotRequest } from "./browserSlot";
export interface DetachedTabTarget {
  readonly tabId: string;
  readonly kind: string;
  readonly title: string;
  readonly sessionId: string;
  readonly projectId?: string;
  readonly targetId?: string;
}

export interface TrayRecentSession {
  readonly sessionId: string;
  readonly title: string;
  readonly projectName?: string;
  readonly active: boolean;
  readonly running: boolean;
  readonly pendingApproval: boolean;
}

export interface TrayStatusSnapshot {
  readonly activeRuns: number;
  readonly pendingApprovals: number;
  readonly recentSessions: readonly TrayRecentSession[];
}

export type AppshotCaptureMode = "screenshot" | "ax_tree" | "both";

export interface AppshotCaptureRequest {
  readonly mode: AppshotCaptureMode;
  readonly targetTitle?: string;
}

export interface AppshotCapturePayload {
  readonly ok: boolean;
  readonly mode: AppshotCaptureMode;
  readonly windowTitle: string;
  readonly screenshotDataUrl: string | null;
  readonly axTreeSummary: string | null;
  readonly capturedAtUnixMs: number;
  readonly localOnlyGuaranteed: true;
  readonly error?: string;
}

export interface DictationDictEntry {
  readonly spoken: string;
  readonly replacement: string;
}

export type OfflineDictationEngineKind = "apple-sf-speech" | "whisper-local" | "dictionary-only";

export interface OfflineDictationStatus {
  readonly available: boolean;
  readonly engine: OfflineDictationEngineKind;
  readonly binaryPath: string | null;
  readonly offlineGuaranteed: true;
  readonly cloudUploadBlocked: true;
  readonly dictionaryPath: string;
  readonly dictionary: readonly DictationDictEntry[];
}

export interface OfflineDictationResult {
  readonly rawText: string;
  readonly text: string;
  readonly engine: OfflineDictationEngineKind;
  readonly substitutionsApplied: number;
  readonly offlineGuaranteed: true;
  readonly cloudUploadBlocked: true;
}

export interface LiveDictationEvent {
  readonly type: "ready" | "partial" | "final" | "stopped" | "error";
  readonly text?: string;
  readonly rawText?: string;
  readonly error?: string;
}

export interface LiveDictationStartResult {
  readonly ok: boolean;
  readonly engine: OfflineDictationEngineKind;
  readonly error?: string;
}

export interface DesktopDelightBridge {
  detachTab(target: DetachedTabTarget): Promise<boolean>;
  detachedTarget(): Promise<DetachedTabTarget | null>;
  detachedBound(success: boolean): Promise<boolean>;
  restoreTab(tabId: string): Promise<boolean>;
  toggleMiniOverlay(): Promise<boolean>;
  submitOverlayPrompt(prompt: string): Promise<void>;
  updateTrayStatus(
    activeRuns: number,
    pendingApprovals: number,
    recentSessions?: readonly TrayRecentSession[]
  ): void;
  captureAppshot(mode: AppshotCaptureMode, targetTitle?: string): Promise<AppshotCapturePayload>;
  getDictationStatus(): Promise<OfflineDictationStatus>;
  setDictationDictionary(
    entries: readonly DictationDictEntry[]
  ): Promise<readonly DictationDictEntry[]>;
  transcribeLocalAudio(textOrWavPath: string): Promise<OfflineDictationResult>;
  startLiveDictation?(locale?: string): Promise<LiveDictationStartResult>;
  stopLiveDictation?(): Promise<void>;
  onDictationEvent?(cb: (event: LiveDictationEvent) => void): () => void;
}

export interface BrowserSlotBridge {
  invoke(request: BrowserSlotRequest): Promise<unknown>;
  onEvent(cb: (event: Record<string, unknown>) => void): () => void;
}

export interface GlassRegionRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius: number;
}

export interface WindowCloseRequest {
  readonly action: "quit" | "close" | "reload";
  readonly unsaved: boolean;
  readonly activeRuns: number;
  readonly activePtys: number;
}

export interface WindowCloseBridge {
  reportUnsavedFiles(dirty: boolean): void;
  onCloseRequest(
    handler: (request: WindowCloseRequest, reply: (approved: boolean) => void) => void
  ): () => void;
}
