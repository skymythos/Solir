export const DESKTOP_DELIGHT_IPC_CHANNELS = {
  DETACH_TAB: "solir:window:detach-tab",
  RESTORE_TAB: "solir:window:restore-tab",
  OVERLAY_TOGGLE: "solir:overlay:toggle",
  OVERLAY_SUBMIT_PROMPT: "solir:overlay:submit-prompt",
  TRAY_UPDATE_STATUS: "solir:tray:update-status",
  APPSHOT_CAPTURE: "solir:appshot:capture",
  DICTATION_GET_STATUS: "solir:dictation:get-status",
  DICTATION_SET_DICTIONARY: "solir:dictation:set-dictionary",
  DICTATION_TRANSCRIBE_LOCAL: "solir:dictation:transcribe-local",
  DICTATION_START_LIVE: "solir:dictation:start-live",
  DICTATION_STOP_LIVE: "solir:dictation:stop-live",
  DICTATION_LIVE_EVENT: "solir:dictation:live-event",
} as const;

export interface DetachTabRequest {
  readonly tabId: string;
  readonly kind: string;
  readonly title: string;
}

export interface TrayStatusSnapshot {
  readonly activeRuns: number;
  readonly pendingApprovals: number;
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
  detachTab(tabId: string, kind: string, title: string): Promise<boolean>;
  restoreTab(tabId: string): Promise<boolean>;
  toggleMiniOverlay(): Promise<boolean>;
  submitOverlayPrompt(prompt: string): Promise<void>;
  updateTrayStatus(activeRuns: number, pendingApprovals: number): void;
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
