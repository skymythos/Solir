import { lazy, Suspense } from "react";
import { activeTerminal, terminalSlotKey, terminalWorkspace } from "@solir/stave";
import { Plus, ShieldCheck, Loader2, RefreshCw } from "lucide-react";
import type { PtySessionSummary } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

const TerminalSurface = lazy(() => import("./TerminalSurface"));

function Opening({ label }: { label: MessageKey }) {
  const { t } = useI18n();
  return (
    <output className="flex h-6 items-center gap-2 px-2 text-xs text-muted-foreground">
      <Loader2 className="size-3 animate-spin" />
      {t(label)}
    </output>
  );
}

function Start({ reason }: { reason?: "failed" | "outside" | "expired" | "retry" }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const keys = {
    failed: "terminal.failed",
    outside: "terminal.outside",
    expired: "terminal.expired",
    retry: "terminal.noConnection",
  } as const;
  let title = t("terminal.emptyTitle");
  if (reason) title = t(keys[reason]);
  const retry = reason === "failed" || reason === "retry";
  let label = t("terminal.newSandboxed");
  if (retry) label = t("terminal.retry");
  return (
    <div className="m-auto flex max-w-xs flex-col items-center gap-2 p-6 text-center text-xs text-muted-foreground">
      <ShieldCheck className="size-6" />
      <output className="font-medium text-foreground">{title}</output>
      {!reason && <span>{t("terminal.emptyDesc")}</span>}
      <Button
        size="sm"
        variant="secondary"
        className="mt-1 gap-1"
        onClick={() => {
          if (reason === "retry") return void dispatch({ kind: "pty.list" });
          void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
        }}
      >
        {retry && <RefreshCw />}
        {!retry && <Plus />}
        {label}
      </Button>
    </div>
  );
}

function Status({ session }: { session: PtySessionSummary }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const connected = useSlice((s) => s.connected);
  const connection = useSlice((s) => s.ptyConnection);
  if (session.running && !connected) return <Opening label="terminal.reconnecting" />;
  if (session.running && connection === "checking") return <Opening label="terminal.connecting" />;
  if (session.running && connection === "ready") return null;
  let label = t("terminal.exited");
  let action = t("terminal.other");
  if (session.running) {
    label = t("terminal.noConnection");
    action = t("terminal.retry");
  }
  return (
    <output className="flex min-h-7 items-center gap-2 border-t border-border px-3 text-xs text-muted-foreground">
      {label}
      <button
        type="button"
        className="cursor-pointer font-medium text-foreground hover:underline"
        onClick={() => {
          if (session.running) return void dispatch({ kind: "pty.list" });
          void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
        }}
      >
        {action}
      </button>
    </output>
  );
}

export function TerminalTabView() {
  const { t } = useI18n();
  const available = useSlice((s) => s.ptyAvailable);
  const worktree = useSlice(terminalWorkspace);
  const session = useSlice(activeTerminal);
  const id = useSlice((s) => s.activePtySessionId);
  const known = useSlice((s) => !!id && !!s.ptySessionsById[id]);
  const opening = useSlice((s) => s.ptyStarting.get(terminalSlotKey(s)));
  const connected = useSlice((s) => s.connected);
  const connection = useSlice((s) => s.ptyConnection);
  const muted = "m-auto max-w-sm px-6 text-center text-xs text-muted-foreground";
  if (!available) return <output className={muted}>{t("terminal.unavailable")}</output>;
  if (!worktree) return <output className={muted}>{t("thread.terminalRequiresCopy")}</output>;
  if (!session)
    return (
      <Empty
        opening={opening}
        known={known}
        target={!!id}
        connected={connected}
        connection={connection}
      />
    );
  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {opening === "opening" && <Opening label="terminal.opening" />}
      <Suspense fallback={<Opening label="terminal.connecting" />}>
        <TerminalSurface
          key={session.sessionId}
          session={session}
          connected={connected && connection === "ready" && session.running}
          opening={opening === "opening"}
        />
      </Suspense>
      <Status session={session} />
    </div>
  );
}

function Empty({
  opening,
  known,
  target,
  connected,
  connection,
}: {
  opening?: string;
  known: boolean;
  target: boolean;
  connected: boolean;
  connection: string;
}) {
  if (!connected) return <Opening label="terminal.reconnecting" />;
  if (opening === "opening") return <Opening label="terminal.opening" />;
  if (opening === "failed") return <Start reason="failed" />;
  if (known) return <Start reason="outside" />;
  if (!target) return <Start />;
  if (connection === "checking") return <Opening label="terminal.connecting" />;
  if (connection === "failed") return <Start reason="retry" />;
  return <Start reason="expired" />;
}
