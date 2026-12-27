import type { BrowserControl } from "./browserProfile";
export type BrowserBoundsRect = {
  readonly scale?: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
export const simpleBrowserActions = [
  "stopLoading",
  "reloadFromOrigin",
  "clearFind",
  "focus",
  "copyScreenshot",
  "clearCache",
  "pauseMedia",
  "resumeMedia",
  "hideMarkers",
  "showMarkers",
  "peekOriginal",
  "endPeek",
] as const;
export type BrowserPageAction =
  | { action: (typeof simpleBrowserActions)[number] }
  | { action: "print" | "openExternal"; url: string }
  | { action: "zoom"; factor: number }
  | { action: "find"; query: string; backwards: boolean; sensitive: boolean; requestId: string };

type Navigation = {
  tabId: string;
  actor?: "agent" | "user";
  url: string;
  allowedHosts?: readonly string[];
};

type BrowserPin = {
  index: number;
  selector: string;
  editing?: boolean;
  page?: string;
  area?: BrowserBoundsRect;
  style?: Readonly<Record<string, string>>;
};

export type BrowserSlotRequest = Readonly<
  | ({ op: "openTab"; mode: "user" | "preview"; bounds?: BrowserBoundsRect } & Navigation)
  | ({ op: "navigate" } & Navigation)
  | { op: "activateTab"; tabId: string; bounds?: BrowserBoundsRect }
  | {
      op: "closeTab" | "reload" | "goForward" | "goBack" | "toggleDevTools" | "captureSnapshot";
      tabId: string;
    }
  | { op: "pageAction"; tabId: string; command: BrowserPageAction }
  | { op: "manage"; tabId: string; command: BrowserControl }
  | { op: "setAgentActive"; tabId: string; active: boolean; allowedHosts?: readonly string[] }
  | { op: "setAnnotationMode"; tabId: string; enabled: boolean }
  | { op: "syncAnnotationPins"; tabId: string; pins: readonly BrowserPin[] }
  | { op: "setBounds"; bounds: BrowserBoundsRect }
  | { op: "setModalVisible"; visible: boolean }
  | { op: "importJsonCookies"; rawPayload: string; domainFilter?: string }
  | { op: "clearCookies" }
  | { op: "listTabs" }
>;
