export interface BrowserBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type BrowserTabMode = "user" | "preview";
export type BrowserNavigationActor = "user" | "agent";

export interface ChromeProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly email?: string;
}

export interface BrowserCookieImportResult {
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly domainsCount: number;
}

export interface BrowserAnnotationRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BrowserAnnotationPin {
  readonly id: string;
  readonly index: number;
  readonly selector: string;
  readonly comment: string;
}

export type BrowserBridgeRequest =
  | {
      readonly op: "openTab";
      readonly tabId: string;
      readonly url: string;
      readonly mode: BrowserTabMode;
      readonly bounds?: BrowserBounds;
      readonly actor?: BrowserNavigationActor;
      readonly allowedHosts?: readonly string[];
    }
  | { readonly op: "activateTab"; readonly tabId: string; readonly bounds?: BrowserBounds }
  | { readonly op: "closeTab"; readonly tabId: string }
  | {
      readonly op: "navigate";
      readonly tabId: string;
      readonly url: string;
      readonly actor?: BrowserNavigationActor;
      readonly allowedHosts?: readonly string[];
    }
  | { readonly op: "goBack"; readonly tabId: string }
  | { readonly op: "goForward"; readonly tabId: string }
  | { readonly op: "reload"; readonly tabId: string }
  | { readonly op: "toggleDevTools"; readonly tabId: string }
  | {
      readonly op: "showAgentCursorOverlay";
      readonly tabId: string;
      readonly statusText: string;
    }
  | { readonly op: "hideAgentCursorOverlay"; readonly tabId: string }
  | { readonly op: "setBounds"; readonly bounds: BrowserBounds }
  | { readonly op: "setModalVisible"; readonly visible: boolean }
  | {
      readonly op: "setAgentActive";
      readonly tabId: string;
      readonly active: boolean;
      readonly allowedHosts?: readonly string[];
    }
  | { readonly op: "listTabs" }
  | { readonly op: "listChromeProfiles" }
  | {
      readonly op: "importChromeCookies";
      readonly profileId: string;
      readonly domainFilter?: string;
    }
  | {
      readonly op: "importJsonCookies";
      readonly rawPayload: string;
      readonly domainFilter?: string;
    }
  | { readonly op: "clearCookies" }
  | { readonly op: "setAnnotationMode"; readonly tabId: string; readonly enabled: boolean }
  | {
      readonly op: "syncAnnotationPins";
      readonly tabId: string;
      readonly pins: readonly BrowserAnnotationPin[];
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
  readonly profiles?: readonly ChromeProfileSummary[];
  readonly cookieImport?: BrowserCookieImportResult;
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
  | { readonly type: "title"; readonly tabId: string; readonly title: string }
  | { readonly type: "suspended"; readonly tabId: string; readonly lastUrl: string }
  | { readonly type: "restored"; readonly tabId: string; readonly url: string }
  | { readonly type: "agentState"; readonly tabId: string; readonly active: boolean }
  | { readonly type: "snapshot"; readonly tabId: string; readonly dataUrl: string | null }
  | {
      readonly type: "blocked";
      readonly tabId: string;
      readonly url: string;
      readonly reason: string;
      readonly actor: BrowserNavigationActor;
    }
  | {
      readonly type: "annotationPicked";
      readonly tabId: string;
      readonly url: string;
      readonly selector: string;
      readonly tagName: string;
      readonly textExcerpt: string;
      readonly rect: BrowserAnnotationRect;
      readonly thumbnailDataUrl?: string;
    };
