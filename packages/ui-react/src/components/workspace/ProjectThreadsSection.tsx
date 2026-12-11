import { ArrowUpRight, GitBranch, MessageSquare, Trash2 } from "lucide-react";
import type { SessionSummary, SessionThreadSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { openThreadInProjectTabs } from "./projectViewMode";

function resolveThreadStatus(
  running: boolean,
  telemetry: SessionThreadSummary | undefined
): string {
  if (running) return "running";
  if (telemetry?.status) return telemetry.status;
  return "done";
}

function mergeThreadTelemetry(
  sess: SessionSummary,
  telemetry: SessionThreadSummary | undefined,
  streamingBySession: Readonly<Record<string, boolean>>
): { status: string; diffText: string; branchLabel: string } {
  const running = Boolean(streamingBySession[sess.id]) || telemetry?.status === "running";
  const status = resolveThreadStatus(running, telemetry);
  const diffText = telemetry?.diffSummary ?? "";
  const branchLabel = sess.branch || telemetry?.branch || sess.cli;
  return { status, diffText, branchLabel };
}

function StatusPill({ status }: { readonly status: string }) {
  const { t } = useI18n();
  if (status === "running") {
    return (
      <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-600">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
        <span>{t("projectTabs.statusRunning")}</span>
      </Badge>
    );
  }
  return <Badge variant="secondary">{t("projectTabs.statusDone")}</Badge>;
}

function ThreadOverviewRow({
  sess,
  telemetry,
  streamingBySession,
  onOpen,
  onMerge,
  onDelete,
}: {
  readonly sess: SessionSummary;
  readonly telemetry: SessionThreadSummary | undefined;
  readonly streamingBySession: Readonly<Record<string, boolean>>;
  readonly onOpen: () => void;
  readonly onMerge: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  const isWorktree = sess.worktreeMode === "worktree";
  const info = mergeThreadTelemetry(sess, telemetry, streamingBySession);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-card/75 px-4 py-3 transition-colors hover:border-border-strong hover:bg-card">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
      >
        <GitBranch className="size-4 shrink-0 text-primary/80" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="truncate font-sans text-[13.5px] font-medium text-foreground">
              {sess.title}
            </span>
            <StatusPill status={info.status} />
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <span className="truncate">{info.branchLabel}</span>
            <span>·</span>
            <span>{sess.cli}</span>
            {info.diffText && (
              <>
                <span>·</span>
                <span className="text-foreground/80">{info.diffText}</span>
              </>
            )}
          </div>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={onOpen} className="h-7 gap-1 px-2.5 text-xs">
          <span>{t("projectTabs.openThread")}</span>
          <ArrowUpRight className="size-3" />
        </Button>
        {isWorktree && (
          <Button size="sm" variant="ghost" onClick={onMerge} className="h-7 px-2 text-xs">
            {t("sidebar.mergeThread")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("sidebar.deleteChat")}
          onClick={onDelete}
          className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function ProjectThreadsSection({
  threads,
  telemetryMap,
  streamingBySession,
}: {
  readonly threads: readonly SessionSummary[];
  readonly telemetryMap: ReadonlyMap<string, SessionThreadSummary>;
  readonly streamingBySession: Readonly<Record<string, boolean>>;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (threads.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card/55 p-6 text-center">
        <MessageSquare className="mx-auto mb-2 size-5 text-muted-foreground" />
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("projectTabs.emptyThreads")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {threads.map((th) => (
        <ThreadOverviewRow
          key={th.id}
          sess={th}
          telemetry={telemetryMap.get(th.id)}
          streamingBySession={streamingBySession}
          onOpen={() => {
            openThreadInProjectTabs(th.id);
            void dispatch({ kind: "session.select", sessionId: th.id });
          }}
          onMerge={() =>
            void dispatch({ kind: "session.merge", sessionId: th.id, cleanupWorktree: false })
          }
          onDelete={() => void dispatch({ kind: "session.delete", sessionId: th.id })}
        />
      ))}
    </div>
  );
}
