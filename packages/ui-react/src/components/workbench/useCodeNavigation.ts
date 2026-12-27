import { useCallback, useState, type RefObject } from "react";
import { navigationTrail, selectedFile, completeFile, type NavigationAction } from "@solir/stave";
import type { EditorPoint, EditorTools } from "../../primitives/editorTools";
import type { LanguageServer } from "@solir/protocol";
import { useI18n, type TranslateFn, type MessageKey } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { languageForFile } from "../../lib/languages";

const statuses = {
  ready: "codeNav.ready",
  waiting: "codeNav.waiting",
  runtime: "codeNav.runtime",
  paused: "codeNav.paused",
  missing: "codeNav.missing",
  unavailable: "codeNav.unavailable",
  unsupported: "codeNav.unsupported",
  failed: "codeNav.failed",
  timeout: "codeNav.timeout",
  stopped: "codeNav.stopped",
  stale: "codeNav.stale",
  busy: "codeNav.busy",
  workspace: "codeNav.workspace",
  cancelled: "codeNav.cancelled",
} as const satisfies Readonly<Record<string, MessageKey>>;
type ServiceStatus = keyof typeof statuses;

function serviceStatus(candidate: string): ServiceStatus {
  if (Object.hasOwn(statuses, candidate)) return candidate as ServiceStatus;
  return "failed";
}

export function statusKey(status: string): MessageKey {
  return statuses[serviceStatus(status)];
}

function fileShortcut(e: KeyboardEvent) {
  if (e.metaKey || e.isComposing) return;
  if (e.key === "F12" && !e.ctrlKey && !e.altKey) {
    if (e.shiftKey) return "references";
    return "definition";
  }
  return historyShortcut(e);
}

function historyShortcut(e: KeyboardEvent) {
  if (!e.ctrlKey || (e.code !== "Minus" && e.key !== "-")) return;
  if (e.shiftKey && !e.altKey) return "forward";
  if (!e.shiftKey && e.altKey !== /mac/i.test(navigator.platform)) return "back";
  return;
}

function serviceLabel(t: TranslateFn, status: ServiceStatus, server?: LanguageServer) {
  let label = t(statuses[status]);
  if (server?.active && status === "ready") label = t("codeNav.active");
  if (status === "runtime" && server?.missingRuntime)
    label = t("codeNav.missingRuntime", { name: server.missingRuntime });
  return label;
}

function useNavigationStatus() {
  const { t } = useI18n();
  const { query, response } = useSlice((s) => s.codeNavigation);
  const workspace = useSlice((s) => s.connected && !!s.activeSessionId);
  let status = serviceStatus(query?.error ?? response?.status ?? "waiting");
  if (!workspace) status = "workspace";
  const server = response?.server;
  const label = serviceLabel(t, status, server);
  let detail = label;
  if (server) detail = [server.name, server.version, label].filter(Boolean).join(" · ");
  return { query, response, status, detail, label };
}

export function useCodeNavigation(tools: RefObject<EditorTools | null>) {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const file = useSlice(selectedFile);
  const { query, response, status, detail, label } = useNavigationStatus();
  const trail = useSlice(navigationTrail);
  const host = useSlice((s) => s.capabilities.supportsLocalPty && s.connected);
  const language = languageForFile(file.path);
  const enabled = Boolean(
    host && language && !file.isBinary && completeFile(file) && file.revision
  );
  const [registering, register] = useState(false);
  const [tip, showTip] = useState(false);
  const { t } = useI18n();
  const attach = useCallback(
    (node: HTMLButtonElement | null) => {
      if (node && enabled && file.requestId && file.revision)
        void dispatch({ kind: "navigation.query", action: "status", line: 0, character: 0 });
    },
    [dispatch, enabled, file.requestId, file.revision]
  );
  function request(action: NavigationAction, point = tools.current?.point()) {
    if (!enabled) return;
    const { line, character } = point ?? { line: 0, character: 0 };
    void dispatch({ kind: "navigation.query", line, character, action });
  }
  function move(
    direction: "back" | "forward",
    point: EditorPoint | undefined = tools.current?.point()
  ) {
    if (point) void dispatch({ kind: "navigation.history", direction, ...point });
  }
  function keyboard(e: KeyboardEvent) {
    const action = fileShortcut(e);
    if (!action || !tools.current) return false;
    if (action === "back" || action === "forward") move(action);
    else if (enabled) request(action);
    else return false;
    return true;
  }
  const dismiss = () => void dispatch({ kind: "navigation.dismiss" });
  const settings = () => void dispatch({ kind: "nav.setSettingsSection", section: "navigation" });
  function fix() {
    const text = t("codeNav.fixDraft", { path: file.path, status: detail });
    const draft = graph.getState().composerDraft;
    dismiss();
    void dispatch({
      kind: "composer.seedDraft",
      switchToChat: true,
      text: [draft, text].filter(Boolean).join("\n\n"),
    });
  }
  function registered(success: boolean) {
    register(false);
    if (!success) return;
    showTip(true);
    request("prepare");
  }
  return {
    attach,
    enabled,
    request,
    move,
    keyboard,
    query,
    response,
    trail,
    language,
    register,
    registering,
    tip,
    showTip,
    registered,
    status,
    detail,
    label,
    dismiss,
    settings,
    fix,
  };
}
export type CodeNavigation = ReturnType<typeof useCodeNavigation>;
