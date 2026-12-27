import { searchLimits } from "../../lib/searchLimits";
import { promptChoice } from "../../primitives/terminalKeys";
import { currentSources } from "@solir/stave";
import type { PtySessionSummary, TerminalSource } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useTerminal } from "../../primitives/useTerminal";
import { useToolKeys, useToolView } from "../ui/ToolChrome";
import { useToolFind } from "../ui/ToolFind";

export const terminalFont = { minimum: 8, maximum: 32, default: 13 } as const;
const multipleSources = 2;

export interface TerminalProps {
  session: PtySessionSummary;
  connected: boolean;
  opening: boolean;
}

function useSources({ session, connected }: TerminalProps) {
  const sources = useSlice(currentSources);
  const dispatch = useDispatch();
  const roots = sources?.roots ?? [];
  const outside = Boolean(
    session.sourceKey &&
    sources?.status === "ready" &&
    !roots.some((r) => r.key === session.sourceKey)
  );
  const pristine = Boolean(connected && session.ownerSessionId && !session.hasInput);
  const hint = pristine && !outside && roots.length >= multipleSources;
  const newSource = (root: TerminalSource) =>
    void dispatch({ kind: "pty.spawn", profile: "sandboxed", sourceKey: root.key });
  function openSource(root: TerminalSource) {
    if (!pristine) return newSource(root);
    void dispatch({
      kind: "pty.spawn",
      profile: "sandboxed",
      sourceKey: root.key,
      replaceSessionId: session.sessionId,
      cols: session.cols,
      rows: session.rows,
    });
  }
  function select(event: KeyboardEvent, search: boolean) {
    const choice = promptChoice(event, roots);
    if (!choice || !hint || search) return false;
    openSource(choice);
    return true;
  }
  return { outside, hint, roots, openSource, newSource, select };
}

function editShortcut(event: KeyboardEvent) {
  if (event.altKey) return false;
  if (event.metaKey && event.key.toLowerCase() === "g") return !event.ctrlKey;
  return (
    (event.metaKey && !event.shiftKey && !event.ctrlKey) ||
    (event.ctrlKey && event.shiftKey && !event.metaKey)
  );
}

export function useSurface(props: TerminalProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { options, adjust } = useToolView();
  const size = options.fontSize ?? terminalFont.default;
  const find = useToolFind();
  const { session } = props;
  const sources = useSources(props);
  const sessions = useSlice((s) => s.ptySessionsById);
  const tabs = useSlice((s) => s.workspaceTabs);
  const hidden = Object.values(sessions).filter(
    (item) =>
      item.running &&
      item.ownerSessionId === session.ownerSessionId &&
      (Boolean(item.ownerSessionId) || item.cwd === session.cwd) &&
      item.profile === "sandboxed" &&
      item.projectId === session.projectId &&
      !tabs.some((tab) => tab.kind === "terminal" && tab.targetId === item.sessionId)
  );
  const resume = (sessionId: string) => void dispatch({ kind: "pty.select", sessionId });
  const terminal = useTerminal(session.sessionId, props.connected, size, find);
  const show = () => find.show(false, terminal.text().slice(0, searchLimits.selectionChars));
  const zoom = (delta: number) =>
    adjust({
      fontSize: Math.min(terminalFont.maximum, Math.max(terminalFont.minimum, size + delta)),
    });
  const reset = () => adjust({ fontSize: terminalFont.default });
  const keys = useToolKeys((event) => {
    if (sources.select(event, find.open)) return true;
    const key = event.key.toLowerCase();
    if (!editShortcut(event) || terminal.failed) return false;
    if (key === "g" && !find.open) return false;
    const shortcuts = new Map<string, () => void>([
      ["f", show],
      ["g", () => terminal.query(1 - 2 * Number(event.shiftKey))],
      ["+", () => zoom(1)],
      ["=", () => zoom(1)],
      ["-", () => zoom(-1)],
      ["0", reset],
    ]);
    const invoke = shortcuts.get(key);
    if (!invoke) return false;
    invoke();
    return true;
  });
  const copy = () =>
    void dispatch({ kind: "ui.copyText", text: terminal.text(), label: t("terminal.copy") });
  const quote = () =>
    void dispatch({
      kind: "composer.setQuote",
      blockId: "terminal:" + session.sessionId,
      sourceLabel: session.cwd,
      text: terminal.text(),
      role: "user",
    });
  const launch = () => void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
  const kill = () => void dispatch({ kind: "pty.kill", sessionId: session.sessionId });
  const { resultCount, resultIndex } = terminal.count;
  let message = t("tool.miss");
  if (resultCount > 0) message = Math.max(0, resultIndex + 1) + " / " + resultCount;
  return {
    ...props,
    ...sources,
    hidden,
    resume,
    find,
    terminal,
    size,
    zoom,
    reset,
    copy,
    quote,
    keys,
    launch,
    kill,
    show,
    message,
  };
}

export type TerminalModel = ReturnType<typeof useSurface>;
