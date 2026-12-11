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

export interface BrowserBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DetailBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly topInset?: number;
  readonly bottomInset?: number;
}

export type BrowserTabMode = "user" | "preview";
export type BrowserNavigationActor = "user" | "agent";

export type BrowserBridgeRequest =
  | {
      readonly op: "openTab";
      readonly tabId: string;
      readonly url: string;
      readonly mode: BrowserTabMode;
      readonly bounds?: BrowserBounds;
      readonly allowedHosts?: readonly string[];
    }
  | {
      readonly op: "activateTab";
      readonly tabId: string;
      readonly bounds?: BrowserBounds;
    }
  | {
      readonly op: "closeTab";
      readonly tabId: string;
    }
  | {
      readonly op: "navigate";
      readonly tabId: string;
      readonly url: string;
      readonly actor?: BrowserNavigationActor;
      readonly allowedHosts?: readonly string[];
    }
  | {
      readonly op: "goBack";
      readonly tabId: string;
    }
  | {
      readonly op: "goForward";
      readonly tabId: string;
    }
  | {
      readonly op: "reload";
      readonly tabId: string;
    }
  | {
      readonly op: "setBounds";
      readonly bounds: BrowserBounds;
    }
  | {
      readonly op: "setModalVisible";
      readonly visible: boolean;
    }
  | {
      readonly op: "setAgentActive";
      readonly tabId: string;
      readonly active: boolean;
      readonly allowedHosts?: readonly string[];
    }
  | {
      readonly op: "listTabs";
    };

export interface BrowserTabSummary {
  readonly tabId: string;
  readonly mode: BrowserTabMode;
  readonly url: string;
  readonly title: string;
  readonly suspended: boolean;
  readonly agentActive: boolean;
  readonly partition: string;
}

export interface BrowserBridgeResponse {
  readonly ok: boolean;
  readonly error?: string;
  readonly tabs?: readonly BrowserTabSummary[];
  readonly activeTabId?: string | null;
}

export type BrowserViewEvent =
  | {
      readonly type: "navigation";
      readonly tabId: string;
      readonly url: string;
      readonly canGoBack: boolean;
      readonly canGoForward: boolean;
      readonly isLoading: boolean;
    }
  | {
      readonly type: "title";
      readonly tabId: string;
      readonly title: string;
    }
  | {
      readonly type: "suspended";
      readonly tabId: string;
      readonly lastUrl: string;
    }
  | {
      readonly type: "restored";
      readonly tabId: string;
      readonly url: string;
    }
  | {
      readonly type: "agentState";
      readonly tabId: string;
      readonly active: boolean;
    }
  | {
      readonly type: "blocked";
      readonly tabId: string;
      readonly url: string;
      readonly reason: string;
      readonly actor: BrowserNavigationActor;
    };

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
  | {
      readonly type: "accentColor";
      readonly accentColorHex: string;
    }
  | {
      readonly type: "menuAction";
      readonly action: HostMenuAction;
    };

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
