import { Fragment, type ReactNode } from "react";
import type { SessionSummary } from "@solir/protocol";
import { localProjectMain, projectThreads, threadLink, type StaveObjectGraph } from "@solir/stave";
import { ArrowUpRight, GitBranch, MessageSquare } from "lucide-react";
import { useOptionalSlice, useOptionalStaveGraph } from "../primitives/StaveContext";

const THREAD_SESSION_ID_RE = /^sess-[a-zA-Z0-9_-]{6,}$/;
const THREAD_SESSION_SPLIT_RE = /\b(sess-[a-zA-Z0-9_-]{6,})\b/g;

function isThreadSessionId(raw: string): boolean {
  return THREAD_SESSION_ID_RE.test(raw.trim());
}

function formatThreadTooltip(session: SessionSummary): string {
  if (session.branch) {
    return `${session.title} · ${session.branch} (${session.id})`;
  }
  return `${session.title} (${session.id})`;
}

function openThreadSession(
  graph: StaveObjectGraph | null,
  sessionId: string,
  blockId?: string
): void {
  if (!graph) return;
  if (blockId)
    return void graph.dispatcher.dispatch({
      kind: "conversation.open",
      href: threadLink(sessionId, blockId),
    });
  const state = graph.getState();
  if (localProjectMain(state) && state.activeTab === "chat") {
    const row = projectThreads(state).find(
      (item) => item.child?.id === sessionId && item.status !== "continued"
    );
    if (row?.activity)
      return void graph.dispatcher.dispatch({
        kind: "project.threads",
        viewKey: state.sessionViewKey,
        pane: "threads",
        id: row.id,
      });
  }
  void graph.dispatcher.dispatch({ kind: "session.select", sessionId });
}

function renderMissingThreadFallback(
  sessionId: string,
  children: ReactNode | undefined,
  fallbackMode: "badge" | "code" | "text"
): ReactNode {
  if (fallbackMode === "code") {
    return (
      <code className="rounded bg-secondary/85 px-1.5 py-0.5 font-mono text-[12.5px] text-foreground">
        {sessionId}
      </code>
    );
  }
  if (fallbackMode === "text") {
    return <>{sessionId}</>;
  }
  return (
    <span
      title={sessionId}
      className="inline-flex items-center rounded bg-secondary/80 px-1.5 py-0.5 font-medium text-foreground/90"
    >
      {children ?? sessionId}
    </span>
  );
}

function ShortcutModeIcon({ worktreeMode }: { readonly worktreeMode?: string }) {
  if (worktreeMode === "worktree") {
    return <GitBranch className="size-3 shrink-0" aria-hidden="true" />;
  }
  return <MessageSquare className="size-3 shrink-0" aria-hidden="true" />;
}

export function ThreadShortcutButton({
  sessionId,
  blockId,
  children,
  fallbackMode = "badge",
}: {
  readonly sessionId: string;
  readonly blockId?: string;
  readonly children?: ReactNode;
  readonly fallbackMode?: "badge" | "code" | "text";
}) {
  const graph = useOptionalStaveGraph();
  const session = useOptionalSlice(
    (s) => s.sessions.find((item) => item.id === sessionId),
    undefined
  );
  const isRunning = useOptionalSlice((s) => Boolean(s.streamingBySession[sessionId]), false);

  if (!session) {
    return renderMissingThreadFallback(sessionId, children, fallbackMode);
  }

  let label: ReactNode = session.title || session.id;
  if (children) {
    label = children;
  }

  return (
    <button
      type="button"
      title={formatThreadTooltip(session)}
      onClick={() => openThreadSession(graph, session.id, blockId)}
      data-thread-shortcut={session.id}
      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/[0.08] px-2 py-0.5 align-baseline font-sans text-[12.5px] font-medium leading-snug text-primary transition-colors hover:border-primary/45 hover:bg-primary/[0.14]"
    >
      <ShortcutModeIcon worktreeMode={session.worktreeMode} />
      {isRunning && (
        <span
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
          aria-hidden="true"
        />
      )}
      <span className="truncate">{label}</span>
      <ArrowUpRight className="size-3 shrink-0 opacity-70" aria-hidden="true" />
    </button>
  );
}

export function InlineCodeOrThread({ code }: { readonly code: string }) {
  if (isThreadSessionId(code)) {
    return <ThreadShortcutButton sessionId={code.trim()} fallbackMode="code" />;
  }
  return (
    <code className="rounded bg-secondary/85 px-1.5 py-0.5 font-mono text-[12.5px] text-foreground">
      {code}
    </code>
  );
}

export function InlineTextWithThreads({ text }: { readonly text: string }) {
  if (!text.includes("sess-")) {
    return <>{text}</>;
  }
  const parts = text.split(THREAD_SESSION_SPLIT_RE);
  return (
    <>
      {parts.map((part, idx) => {
        if (!part) return null;
        if (isThreadSessionId(part)) {
          return <ThreadShortcutButton key={idx} sessionId={part} fallbackMode="text" />;
        }
        return <Fragment key={idx}>{part}</Fragment>;
      })}
    </>
  );
}
