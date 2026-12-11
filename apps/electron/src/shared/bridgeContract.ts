import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserViewEvent,
} from "./browserContract";

export * from "./browserContract";

export const SOLIR_IPC_CHANNELS = {
  NATIVE_INVOKE: "solir:native:invoke",
  LINK_SEND: "solir:link:send",
  LINK_BATCH: "solir:link:batch",
  PTY_SEND: "solir:pty:send",
  PTY_BATCH: "solir:pty:batch",
  BROWSER_INVOKE: "solir:browser:invoke",
  BROWSER_EVENT: "solir:browser:event",
  HOST_EVENT: "solir:host:event",
  CONTEXT_MENU: "solir:host:context-menu",
  CHROME_HAS_NATIVE: "solir:chrome:has-native",
  CHROME_UPDATE_PROJECTION: "solir:chrome:update-projection",
  CHROME_INTENT: "solir:chrome:intent",
  CHROME_DETAIL_BOUNDS: "solir:chrome:detail-bounds",
  CHROME_GET_DETAIL_BOUNDS: "solir:chrome:get-detail-bounds",
} as const;

export type ElectronHostPlatform = "macos" | "windows" | "linux";

export interface PtyChunkPayload {
  readonly sessionId: string;
  readonly bytes: ArrayBuffer;
}

export interface DetailBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly topInset?: number;
  readonly bottomInset?: number;
}

export type HostMenuAction =
  | "command-palette"
  | "new-thread"
  | "new-terminal"
  | "toggle-sidebar"
  | "toggle-inspector"
  | "toggle-terminal"
  | "toggle-browser"
  | "cycle-layout"
  | "reopen-closed-tab"
  | "open-review"
  | "mode-chat"
  | "mode-code"
  | "open-settings"
  | "reload-view";

export type HostSurfaceEvent =
  | {
      readonly type: "theme";
      readonly shouldUseDarkColors: boolean;
      readonly themeSource: "system" | "light" | "dark";
    }
  | { readonly type: "accentColor"; readonly accentColorHex: string }
  | { readonly type: "menuAction"; readonly action: HostMenuAction };

export interface NativeContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly type?: "normal" | "separator";
}

export interface SolirElectronBridge {
  readonly host: "electron";
  readonly platform: ElectronHostPlatform;
  readonly hasNativeChrome: boolean;
  readonly link: {
    send(frame: ArrayBuffer): Promise<void>;
    onFrame(cb: (frame: ArrayBuffer) => void): () => void;
    onFrameBatch(cb: (frames: ArrayBuffer[]) => void): () => void;
  };
  readonly native: {
    invoke(method: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  readonly pty: {
    send(sessionId: string, bytes: ArrayBuffer): Promise<void>;
    onChunk(cb: (chunk: PtyChunkPayload) => void): () => void;
    onChunkBatch(cb: (chunks: PtyChunkPayload[]) => void): () => void;
  };
  readonly browser: {
    invoke(request: BrowserBridgeRequest): Promise<BrowserBridgeResponse>;
    onEvent(cb: (event: BrowserViewEvent) => void): () => void;
  };
  readonly hostEvents: {
    onEvent(cb: (event: HostSurfaceEvent) => void): () => void;
    showContextMenu(items: readonly NativeContextMenuItem[]): Promise<string | null>;
  };
  readonly component: {
    updateProjection(json: string): Promise<void>;
    onIntent(cb: (intent: Record<string, unknown>) => void): () => void;
    onDetailBounds(cb: (bounds: DetailBounds) => void): () => void;
  };
}
