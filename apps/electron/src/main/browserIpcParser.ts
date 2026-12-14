import type {
  BrowserAnnotationPin,
  BrowserBounds,
  BrowserBridgeRequest,
  BrowserNavigationActor,
  BrowserTabMode,
} from "../shared/bridgeContract";

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function requireNonEmptyString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Expected non-empty string argument "${key}"`);
  }
  return val.trim();
}

function requireBoolean(args: Record<string, unknown>, key: string): boolean {
  const val = args[key];
  if (typeof val !== "boolean") {
    throw new Error(`Expected boolean argument "${key}"`);
  }
  return val;
}

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      out.push(item);
    }
  }
  return out;
}

function parseBounds(raw: unknown): BrowserBounds {
  if (!isRecord(raw)) {
    throw new Error("Invalid browser bounds");
  }
  const fields = ["x", "y", "width", "height"] as const;
  for (const field of fields) {
    if (typeof raw[field] !== "number" || !Number.isFinite(raw[field])) {
      throw new Error(`Invalid browser bounds.${field}`);
    }
  }
  return {
    x: Math.round(raw.x as number),
    y: Math.round(raw.y as number),
    width: Math.max(0, Math.round(raw.width as number)),
    height: Math.max(0, Math.round(raw.height as number)),
  };
}

function parseOptionalBounds(raw: unknown): BrowserBounds | undefined {
  if (raw === undefined || raw === null) return undefined;
  return parseBounds(raw);
}

function parseBrowserMode(raw: unknown): BrowserTabMode {
  if (raw === "preview") return "preview";
  return "user";
}

function parseOptionalTrimmedString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function parseAnnotationPin(raw: unknown): BrowserAnnotationPin | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.selector !== "string") return null;
  if (typeof raw.index !== "number" || !Number.isFinite(raw.index)) return null;
  const id = raw.id.trim();
  const selector = raw.selector.trim();
  if (!id || !selector) return null;
  let comment = "";
  if (typeof raw.comment === "string") comment = raw.comment;
  return { id, index: Math.max(1, Math.round(raw.index)), selector, comment };
}

function parseAnnotationPins(raw: unknown): BrowserAnnotationPin[] {
  if (!Array.isArray(raw)) return [];
  const pins: BrowserAnnotationPin[] = [];
  for (const item of raw) {
    const parsed = parseAnnotationPin(item);
    if (parsed !== null) pins.push(parsed);
  }
  return pins;
}

function parseBrowserActor(raw: unknown): BrowserNavigationActor {
  if (raw === "agent") return "agent";
  return "user";
}

const BROWSER_PARSERS: Record<string, (raw: Record<string, unknown>) => BrowserBridgeRequest> = {
  openTab: (raw) => ({
    op: "openTab",
    tabId: requireNonEmptyString(raw, "tabId"),
    url: requireNonEmptyString(raw, "url"),
    mode: parseBrowserMode(raw.mode),
    bounds: parseOptionalBounds(raw.bounds),
    actor: parseBrowserActor(raw.actor),
    allowedHosts: parseStringArray(raw.allowedHosts),
  }),
  activateTab: (raw) => ({
    op: "activateTab",
    tabId: requireNonEmptyString(raw, "tabId"),
    bounds: parseOptionalBounds(raw.bounds),
  }),
  closeTab: (raw) => ({ op: "closeTab", tabId: requireNonEmptyString(raw, "tabId") }),
  navigate: (raw) => ({
    op: "navigate",
    tabId: requireNonEmptyString(raw, "tabId"),
    url: requireNonEmptyString(raw, "url"),
    actor: parseBrowserActor(raw.actor),
    allowedHosts: parseStringArray(raw.allowedHosts),
  }),
  goBack: (raw) => ({ op: "goBack", tabId: requireNonEmptyString(raw, "tabId") }),
  goForward: (raw) => ({ op: "goForward", tabId: requireNonEmptyString(raw, "tabId") }),
  reload: (raw) => ({ op: "reload", tabId: requireNonEmptyString(raw, "tabId") }),
  toggleDevTools: (raw) => ({ op: "toggleDevTools", tabId: requireNonEmptyString(raw, "tabId") }),
  showAgentCursorOverlay: (raw) => ({
    op: "showAgentCursorOverlay",
    tabId: requireNonEmptyString(raw, "tabId"),
    statusText: requireNonEmptyString(raw, "statusText"),
  }),
  hideAgentCursorOverlay: (raw) => ({
    op: "hideAgentCursorOverlay",
    tabId: requireNonEmptyString(raw, "tabId"),
  }),
  setBounds: (raw) => ({ op: "setBounds", bounds: parseBounds(raw.bounds) }),
  setModalVisible: (raw) => ({
    op: "setModalVisible",
    visible: requireBoolean(raw, "visible"),
  }),
  setAgentActive: (raw) => ({
    op: "setAgentActive",
    tabId: requireNonEmptyString(raw, "tabId"),
    active: requireBoolean(raw, "active"),
    allowedHosts: parseStringArray(raw.allowedHosts),
  }),
  listTabs: () => ({ op: "listTabs" }),
  listChromeProfiles: () => ({ op: "listChromeProfiles" }),
  importChromeCookies: (raw) => ({
    op: "importChromeCookies",
    profileId: requireNonEmptyString(raw, "profileId"),
    domainFilter: parseOptionalTrimmedString(raw.domainFilter),
  }),
  importJsonCookies: (raw) => ({
    op: "importJsonCookies",
    rawPayload: requireNonEmptyString(raw, "rawPayload"),
    domainFilter: parseOptionalTrimmedString(raw.domainFilter),
  }),
  clearCookies: () => ({ op: "clearCookies" }),
  setAnnotationMode: (raw) => ({
    op: "setAnnotationMode",
    tabId: requireNonEmptyString(raw, "tabId"),
    enabled: requireBoolean(raw, "enabled"),
  }),
  syncAnnotationPins: (raw) => ({
    op: "syncAnnotationPins",
    tabId: requireNonEmptyString(raw, "tabId"),
    pins: parseAnnotationPins(raw.pins),
  }),
};

export function parseBrowserRequest(raw: unknown): BrowserBridgeRequest {
  if (!isRecord(raw) || typeof raw.op !== "string") {
    throw new Error("Invalid browser IPC request");
  }
  const parser = BROWSER_PARSERS[raw.op];
  if (!parser) {
    throw new Error(`Unsupported browser op: ${raw.op}`);
  }
  return parser(raw);
}
