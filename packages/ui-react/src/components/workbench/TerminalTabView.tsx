import { lazy, Suspense } from "react";
import { isBoundResource } from "@solir/stave";
import { Plus, ShieldCheck, X } from "lucide-react";
import type { PtySessionSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

const TerminalSurface = lazy(() => import("./TerminalSurface"));

function TerminalActions({ session }: { session?: PtySessionSummary }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex min-w-0 items-center gap-1">
      {session && (
        <>
          <span
            className="inline-flex shrink-0 items-center text-muted-foreground"
            title={t("terminal.sandboxedBadge")}
          >
            <ShieldCheck className="size-3.5" />
            <span className="sr-only">{t("terminal.sandboxedBadge")}</span>
          </span>
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground"
            title={session.cwd}
          >
            {session.cwd || session.sessionId}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {`${session.cols}×${session.rows}`}
          </span>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        title={t("terminal.newSandboxed")}
        onClick={() => void dispatch({ kind: "pty.spawn", profile: "sandboxed" })}
        className="h-7 shrink-0 gap-1 px-1.5 text-[11px]"
      >
        <Plus className="size-3.5" />
        <span className={session && "sr-only"}>{t("terminal.newSandboxed")}</span>
      </Button>
      {session && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label={t("terminal.closeSessionAria")}
          title={t("terminal.closeSessionAria")}
          onClick={() => void dispatch({ kind: "pty.kill", sessionId: session.sessionId })}
        >
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function TerminalTabView() {
  const { t } = useI18n();
  const ptyAvailable = useSlice((s) => s.ptyAvailable);
  const worktree = useSlice(
    (s) =>
      s.sessions.find(
        (x) => x.id === s.activeSessionId && !x.archived && x.projectId === s.activeProjectId
      )?.worktreePath
  );
  const activePtySessionId = useSlice((s) => s.activePtySessionId);
  const activeSession = useSlice((s) => {
    if (!activePtySessionId || !isBoundResource(s, "terminal", activePtySessionId)) return;
    const session = s.ptySessionsById[activePtySessionId];
    if (
      session?.running &&
      session.projectId === s.activeProjectId &&
      session.profile === "sandboxed"
    )
      return session;
  });

  if (!ptyAvailable) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-border bg-card p-4 text-center text-xs text-muted-foreground">
        {t("terminal.unavailable")}
      </div>
    );
  }

  if (!worktree)
    return (
      <output className="m-auto px-6 text-center text-xs text-muted-foreground">
        {t("thread.terminalRequiresCopy")}
      </output>
    );
  if (activePtySessionId && !activeSession)
    return (
      <output className="m-auto text-sm text-muted-foreground">{t("terminal.expired")}</output>
    );

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden">
      <TerminalActions session={activeSession} />
      {!activeSession && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/60 p-5 text-center">
          <ShieldCheck className="size-6 text-[var(--ok)]" />
          <div className="space-y-1">
            <div className="text-xs font-semibold text-foreground">{t("terminal.emptyTitle")}</div>
            <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground">
              {t("terminal.emptyDesc")}
            </p>
          </div>
        </div>
      )}

      {activeSession && (
        <Suspense fallback={null}>
          <TerminalSurface key={activeSession.sessionId} sessionId={activeSession.sessionId} />
        </Suspense>
      )}
    </div>
  );
}
