import { AlertTriangle, Plus, ShieldCheck, Terminal as TerminalIcon, X } from "lucide-react";
import type { PtySessionSummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { mountXtermSession } from "./terminalMount";

function resolveProfileBadgeVariant(session: PtySessionSummary): BadgeProps["variant"] {
  if (session.profile === "host_shell") return "destructive";
  return "ok";
}

function resolveProfileBadgeLabel(session: PtySessionSummary, t: TranslateFn): string {
  if (session.profile === "host_shell") return t("terminal.hostShellBadge");
  return t("terminal.sandboxedBadge");
}

function resolveSessionTabClass(isActive: boolean, isHostShell: boolean): string {
  if (isActive && isHostShell) {
    return "border-destructive/50 bg-destructive/15 text-destructive";
  }
  if (isActive) {
    return "border-border bg-card text-foreground shadow-xs";
  }
  return "border-transparent bg-secondary/60 text-muted-foreground hover:text-foreground";
}

function renderSessionBadge(session: PtySessionSummary, t: TranslateFn) {
  let tooltip: string | undefined;
  if (session.profile === "host_shell") {
    tooltip = t("terminal.hostShellTooltip");
  }
  return (
    <Badge variant={resolveProfileBadgeVariant(session)} title={tooltip}>
      {resolveProfileBadgeLabel(session, t)}
    </Badge>
  );
}

function TerminalSessionStrip({
  sessions,
  activeSessionId,
}: {
  sessions: readonly PtySessionSummary[];
  activeSessionId: string | null;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {sessions.map((session, idx) => {
        const isActive = session.sessionId === activeSessionId;
        const isHostShell = session.profile === "host_shell";
        return (
          <div
            key={session.sessionId}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors",
              resolveSessionTabClass(isActive, isHostShell)
            )}
          >
            <button
              type="button"
              onClick={() => void dispatch({ kind: "pty.select", sessionId: session.sessionId })}
              className="inline-flex cursor-pointer items-center gap-1"
            >
              <TerminalIcon className="size-3" />
              <span className="font-mono">{`#${idx + 1}`}</span>
            </button>
            <button
              type="button"
              aria-label={t("terminal.closeSessionAria")}
              onClick={() => void dispatch({ kind: "pty.kill", sessionId: session.sessionId })}
              className="inline-flex cursor-pointer items-center rounded p-0.5 hover:bg-background/60"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="outline"
        onClick={() => void dispatch({ kind: "pty.spawn", profile: "sandboxed" })}
        className="h-7 gap-1 px-2 text-[11px]"
      >
        <Plus className="size-3" />
        <span>{t("terminal.newSandboxed")}</span>
      </Button>
      <Button
        size="sm"
        variant="ghost"
        title={t("terminal.hostShellTooltip")}
        onClick={() => void dispatch({ kind: "pty.spawn", profile: "host_shell" })}
        className="h-7 gap-1 px-2 text-[11px] text-[var(--warn)] hover:bg-destructive/10 hover:text-destructive"
      >
        <AlertTriangle className="size-3" />
        <span>{t("terminal.newHostShell")}</span>
      </Button>
    </div>
  );
}

function TerminalViewport({ session }: { session: PtySessionSummary }) {
  const graph = useStaveGraph();
  const { t } = useI18n();

  const attachContainer = (el: HTMLDivElement | null) => {
    if (!el) return;
    return mountXtermSession(el, graph, session.sessionId);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {renderSessionBadge(session, t)}
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {session.cwd || session.sessionId}
          </span>
        </div>
        <span className="font-mono text-[10px] text-muted-foreground">
          {`${session.cols}x${session.rows}`}
        </span>
      </div>

      {session.profile === "host_shell" && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-[11px] text-destructive"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{t("terminal.hostShellWarning")}</span>
        </div>
      )}

      <div
        ref={attachContainer}
        data-testid="solir-xterm-container"
        className="min-h-[200px] flex-1 overflow-hidden rounded-xl border border-border bg-[#111113] p-1.5"
      />
    </div>
  );
}

export function TerminalTabView() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const ptyAvailable = useSlice((s) => s.ptyAvailable);
  const ptySessionsById = useSlice((s) => s.ptySessionsById);
  const activePtySessionId = useSlice((s) => s.activePtySessionId);

  if (!ptyAvailable) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-border bg-card p-4 text-center text-xs text-muted-foreground">
        {t("terminal.unavailable")}
      </div>
    );
  }

  const sessions = Object.values(ptySessionsById);
  const activeSession =
    (activePtySessionId && ptySessionsById[activePtySessionId]) || sessions[0] || null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden">
      <TerminalSessionStrip
        sessions={sessions}
        activeSessionId={activeSession?.sessionId ?? null}
      />

      {!activeSession && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/60 p-5 text-center">
          <ShieldCheck className="size-6 text-[var(--ok)]" />
          <div className="space-y-1">
            <div className="text-xs font-semibold text-foreground">{t("terminal.emptyTitle")}</div>
            <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground">
              {t("terminal.emptyDesc")}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              size="sm"
              onClick={() => void dispatch({ kind: "pty.spawn", profile: "sandboxed" })}
            >
              {t("terminal.newSandboxed")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              title={t("terminal.hostShellTooltip")}
              onClick={() => void dispatch({ kind: "pty.spawn", profile: "host_shell" })}
              className="border-destructive/40 text-destructive hover:bg-destructive/10"
            >
              {t("terminal.newHostShell")}
            </Button>
          </div>
        </div>
      )}

      {activeSession && <TerminalViewport key={activeSession.sessionId} session={activeSession} />}
    </div>
  );
}
