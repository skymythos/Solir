import { browserLimits, isWebScheme } from "@solir/stave";

const maximumResourceBytes = 3 * 1024 * 1024;
const maximumContentItems = 64;
const maximumMessageBytes = 32768;
const maximumFrameHeight = 720;
const minimumFrameHeight = 116;
const maximumRequestChars = 128;
const appMethod = {
  openLink: "ui/open-link",
  message: "ui/message",
  updateModelContext: "ui/update-model-context",
  initialized: "ui/notifications/initialized",
  sizeChanged: "ui/notifications/size-changed",
  initialize: "ui/initialize",
  ping: "ping",
} as const;

type Dict = Record<string, unknown>;
type Send = (body: Dict) => void;
export type AppSource = {
  readonly uri: string;
  readonly html: string;
  readonly input: unknown;
  readonly result: unknown;
};
export type AppRequest = {
  readonly id: string | number;
  readonly kind: "message" | "link" | "context";
  readonly text: string;
  readonly finish: (accepted: boolean) => void;
};
type AppHooks = {
  readonly send: Send;
  readonly ready: () => void;
  readonly resize: (n: number) => void;
  readonly review: (proposal: AppRequest) => void;
};
function object(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function readApp(bytes: Uint8Array): AppSource {
  if (bytes.byteLength > maximumResourceBytes) throw new Error("Resource too large");
  const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (
    !object(data) ||
    typeof data.uri !== "string" ||
    !data.uri.startsWith("ui://") ||
    typeof data.html !== "string" ||
    !data.html.trim()
  )
    throw new Error("No application");
  return { uri: data.uri, html: data.html, input: data.input, result: data.result };
}

function link(params: Dict) {
  if (typeof params.url !== "string" || params.url.length > browserLimits.urlChars) return;
  try {
    const value = new URL(params.url);
    if (value.username || value.password || !isWebScheme(value.protocol)) return;
    return value.href;
  } catch {
    return;
  }
}

function messageText(params: Dict) {
  const content = params.content;
  if (!Array.isArray(content) || content.length > maximumContentItems) return;
  const fragments = [];
  let bytes = 0;
  for (const entry of content) {
    if (!object(entry) || entry.type !== "text" || typeof entry.text !== "string") return;
    bytes += new TextEncoder().encode(entry.text).length;
    if (bytes > maximumMessageBytes) return;
    fragments.push(entry.text);
  }
  return fragments.join("\n").trim();
}

function proposal(method: string, params: Dict) {
  if (method === appMethod.openLink) return { kind: "link" as const, text: link(params) };
  if (method === appMethod.message) return { kind: "message" as const, text: messageText(params) };
  if (method === appMethod.updateModelContext)
    return { kind: "context" as const, text: messageText(params) };
  return undefined;
}
export function appChannel(source: AppSource, hooks: AppHooks, wide: boolean, theme: string) {
  let phase: "start" | "waiting" | "ready" | "closed" = "start";
  let pending = false;
  const post = (method: string, params: unknown) => hooks.send({ jsonrpc: "2.0", method, params });
  const mode = (wide && "fullscreen") || "inline";
  function initialize(id: number | string) {
    phase = "waiting";
    hooks.send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2026-01-26",
        hostInfo: { name: "Solir", version: "1.0.0" },
        hostCapabilities: {
          message: { text: {} },
          openLinks: {},
          updateModelContext: { text: {} },
        },
        hostContext: {
          theme,
          displayMode: mode,
          availableDisplayModes: [mode],
          platform: "desktop",
        },
      },
    });
  }
  function notify(method: string, params: Dict) {
    if (method === appMethod.initialized && phase === "waiting") {
      phase = "ready";
      hooks.ready();
      post("ui/notifications/tool-input", { arguments: source.input ?? {} });
      post("ui/notifications/tool-result", source.result ?? { content: [] });
      return;
    }
    if (
      phase === "ready" &&
      method === appMethod.sizeChanged &&
      typeof params.height === "number" &&
      Number.isFinite(params.height)
    )
      hooks.resize(
        Math.min(maximumFrameHeight, Math.max(minimumFrameHeight, Math.ceil(params.height)))
      );
  }
  function request(id: number | string, method: string, params: Dict) {
    const error = (code: number, message: string) =>
      hooks.send({ jsonrpc: "2.0", id, error: { code, message } });
    if (method === appMethod.initialize && phase === "start") return initialize(id);
    if (method === appMethod.ping) return hooks.send({ jsonrpc: "2.0", id, result: {} });
    if (phase !== "ready" || pending) return error(-32000, "App not ready");
    const next = proposal(method, params);
    if (!next?.text) return error(-32601, "Operation unavailable");
    pending = true;
    let consumed = false;
    hooks.review({
      id,
      kind: next.kind,
      text: next.text,
      finish(accepted) {
        if (consumed || phase !== "ready") return;
        pending = false;
        consumed = true;
        if (!accepted) return error(-32000, "Declined");
        hooks.send({ jsonrpc: "2.0", id, result: {} });
      },
    });
  }
  function receive(payload: unknown) {
    if (
      phase === "closed" ||
      !object(payload) ||
      payload.jsonrpc !== "2.0" ||
      typeof payload.method !== "string"
    )
      return;
    const { method, id } = payload;
    const params = (object(payload.params) && payload.params) || {};
    if (id === undefined) return notify(method, params);
    if (validId(id)) request(id, method, params);
  }
  return {
    receive,
    close() {
      if (phase === "ready")
        post("ui/notifications/host-context-changed", { visibility: "hidden" });
      phase = "closed";
    },
  };
}

function validId(id: unknown): id is string | number {
  return (
    (typeof id === "string" && id.length <= maximumRequestChars) ||
    (typeof id === "number" && Number.isSafeInteger(id))
  );
}
