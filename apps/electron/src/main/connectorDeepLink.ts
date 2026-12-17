import type { HostSurfaceEvent } from "../shared/bridgeContract";

export const CONNECTOR_DEEP_LINK_SCHEME = "skymythos-connector";

export type ConnectorDeepLinkIntent =
  | {
      readonly kind: "pair";
      readonly rawUrl: string;
      readonly endpointUrl: string;
      readonly pairingCode: string;
      readonly label: string;
    }
  | {
      readonly kind: "pack-config";
      readonly rawUrl: string;
      readonly serverUrl: string;
      readonly workspaceId: string;
    };

function normalizeHttpUrl(raw: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function parsePairIntent(parsed: URL, rawUrl: string): ConnectorDeepLinkIntent {
  const rawEndpoint = parsed.searchParams.get("endpoint") ?? parsed.searchParams.get("server");
  const code = parsed.searchParams.get("code") ?? "";
  const label = parsed.searchParams.get("label") ?? "";
  return {
    kind: "pair",
    rawUrl,
    endpointUrl: normalizeHttpUrl(rawEndpoint),
    pairingCode: code.trim(),
    label: label.trim(),
  };
}

function parsePackConfigIntent(parsed: URL, rawUrl: string): ConnectorDeepLinkIntent {
  const rawServer = parsed.searchParams.get("server") ?? parsed.searchParams.get("endpoint");
  const workspace = parsed.searchParams.get("workspace") ?? "";
  return {
    kind: "pack-config",
    rawUrl,
    serverUrl: normalizeHttpUrl(rawServer),
    workspaceId: workspace.trim(),
  };
}

export function parseConnectorDeepLink(rawUrl: string): ConnectorDeepLinkIntent | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${CONNECTOR_DEEP_LINK_SCHEME}:`) return null;
  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, "")).toLowerCase();
  if (action === "pair") return parsePairIntent(parsed, trimmed);
  if (action === "pack-config") return parsePackConfigIntent(parsed, trimmed);
  return null;
}

export function findConnectorDeepLinkInArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (typeof arg !== "string") continue;
    if (parseConnectorDeepLink(arg) !== null) return arg.trim();
  }
  return null;
}

export interface DeepLinkDispatcherDeps<TWindow> {
  readonly getMainWindow: () => TWindow | null;
  readonly openWindow: () => void;
  readonly isWindowLoaded: (win: TWindow) => boolean;
  readonly focusWindow: (win: TWindow) => void;
  readonly sendEvent: (win: TWindow, event: HostSurfaceEvent) => void;
}

export function createConnectorDeepLinkDispatcher<TWindow>(deps: DeepLinkDispatcherDeps<TWindow>) {
  let pendingUrl: string | null = null;

  const dispatchUrl = (url: string): void => {
    const intent = parseConnectorDeepLink(url);
    if (intent === null) return;
    pendingUrl = intent.rawUrl;
    const win = deps.getMainWindow();
    if (win === null) {
      deps.openWindow();
      return;
    }
    deps.focusWindow(win);
    if (!deps.isWindowLoaded(win)) return;
    const next = pendingUrl;
    pendingUrl = null;
    if (next !== null) {
      deps.sendEvent(win, { type: "connectorDeepLink", url: next });
    }
  };

  const flushLoadedWindow = (win: TWindow): void => {
    if (pendingUrl === null) return;
    const next = pendingUrl;
    pendingUrl = null;
    deps.sendEvent(win, { type: "connectorDeepLink", url: next });
  };

  return { dispatchUrl, flushLoadedWindow };
}

export function createPendingDeepLinkChannel() {
  let activeDispatch: ((url: string) => void) | null = null;
  const queue: string[] = [];

  const enqueueOrDispatch = (url: string): void => {
    if (activeDispatch !== null) {
      activeDispatch(url);
      return;
    }
    queue.push(url);
  };

  const attachDispatcher = (dispatch: (url: string) => void, argv: readonly string[]): void => {
    activeDispatch = dispatch;
    const argLink = findConnectorDeepLinkInArgv(argv);
    if (argLink !== null) queue.push(argLink);
    while (queue.length > 0) {
      const next = queue.shift();
      if (next) dispatch(next);
    }
  };

  return { enqueueOrDispatch, attachDispatcher };
}
