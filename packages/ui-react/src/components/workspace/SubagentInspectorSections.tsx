import { ArrowUpRight, Clock, Cpu, RefreshCw, Terminal } from "lucide-react";
import type { StreamBlock, SubagentActivityItem, SubagentStatusName } from "@solir/protocol";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);

export const SUBAGENT_STATUS_META: Readonly<
  Record<
    SubagentStatusName,
    {
      readonly labelKey: MessageKey;
      readonly variant: "secondary" | "outline" | "ok" | "warn" | "destructive";
    }
  >
> = {
  pending: { labelKey: "sidebar.pendingCount", variant: "secondary" },
  running: { labelKey: "projectTabs.statusRunning", variant: "outline" },
  waiting_approval: { labelKey: "projectTabs.statusWaitingApproval", variant: "warn" },
  completed: { labelKey: "projectTabs.statusDone", variant: "ok" },
  failed: { labelKey: "projectTabs.statusFailed", variant: "destructive" },
  interrupted: { labelKey: "projectTabs.statusInterrupted", variant: "warn" },
};

function formatDurationMs(durationMs?: number): string | null {
  if (!durationMs || durationMs <= 0) return null;
  if (durationMs < 1000) return `${durationMs}ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const mins = Math.floor(durationMs / 60_000);
  const secs = Math.round((durationMs % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

function truncatePreview(raw: string): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= 240) return normalized;
  return `${normalized.slice(0, 239)}…`;
}

export function SubagentMetricsRow({ item }: { readonly item: SubagentActivityItem }) {
  const { t } = useI18n();
  const durationLabel = formatDurationMs(item.durationMs);
  const inTokens = item.inputTokens ?? 0;
  const outTokens = item.outputTokens ?? 0;
  const hasTokens = inTokens > 0 || outTokens > 0;
  if (!durationLabel && !hasTokens) return null;

  return (
    <div data-testid="solir-subagent-metrics" className="grid grid-cols-2 gap-2 text-xs">
      {durationLabel && (
        <div className="rounded-xl border border-border/75 bg-secondary/40 px-3 py-2">
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Clock className="size-3" />
            <span>{t("subagent.durationLabel")}</span>
          </div>
          <div className="mt-0.5 font-mono text-xs font-medium text-foreground">
            {durationLabel}
          </div>
        </div>
      )}
      {hasTokens && (
        <div className="rounded-xl border border-border/75 bg-secondary/40 px-3 py-2">
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Cpu className="size-3" />
            <span>{t("subagent.tokensLabel")}</span>
          </div>
          <div className="mt-0.5 font-mono text-xs font-medium text-foreground">
            {t("subagent.tokensValue", {
              input: inTokens.toLocaleString(),
              output: outTokens.toLocaleString(),
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function SubagentToolTraceSection({ toolCalls }: { readonly toolCalls: readonly string[] }) {
  const { t } = useI18n();

  return (
    <section data-testid="solir-subagent-tool-calls" className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Terminal className="size-3.5 text-primary/80" />
          <span>{t("subagent.toolCallsLabel")}</span>
        </div>
        <Badge variant="secondary" className="font-mono text-[10.5px]">
          {toolCalls.length}
        </Badge>
      </div>
      <ol className="space-y-1 rounded-xl border border-border/75 bg-secondary/35 p-2.5">
        {toolCalls.map((call, idx) => (
          <li
            key={`${idx}-${call}`}
            className="flex items-start gap-2 font-mono text-[11.5px] leading-snug text-foreground/90"
          >
            <span className="w-5 shrink-0 text-right text-muted-foreground">{idx + 1}.</span>
            <span className="min-w-0 flex-1 break-all">{call}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function collectChildBlocks(
  ids: readonly string[],
  blocksById: Readonly<Record<string, StreamBlock>>
): readonly StreamBlock[] {
  const out: StreamBlock[] = [];
  for (const id of ids) {
    const blk = blocksById[id];
    if (blk) out.push(blk);
  }
  return out;
}

export function ChildThreadPreviewSection({
  childSessionId,
  onOpenThread,
}: {
  readonly childSessionId: string;
  readonly onOpenThread: (sessionId: string) => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const blockIds = useSlice((s) => s.blockIdsBySession[childSessionId] ?? EMPTY_BLOCK_IDS);
  const blocksById = useSlice((s) => s.blocksById);
  const loading = useSlice((s) => Boolean(s.loadingSessionIds[childSessionId]));
  const blocks = collectChildBlocks(blockIds, blocksById);

  return (
    <section
      data-testid="solir-subagent-child-section"
      className="space-y-2.5 border-t border-border/75 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {t("subagent.childThreadTitle")}
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="solir-subagent-refresh-child-btn"
            disabled={loading}
            onClick={() =>
              void dispatch({
                kind: "session.loadBlocks",
                sessionId: childSessionId,
                force: true,
              })
            }
            className="h-7 gap-1 px-2 text-xs"
          >
            <RefreshCw className="size-3" />
            <span>{t("subagent.refreshChildBlocks")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="solir-subagent-open-child-btn"
            onClick={() => onOpenThread(childSessionId)}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <span>{t("subagent.openChildThread")}</span>
            <ArrowUpRight className="size-3.5" />
          </Button>
        </div>
      </div>

      {loading && (
        <div className="rounded-xl border border-border/75 bg-secondary/35 px-3 py-4 text-center text-xs text-muted-foreground">
          {t("subagent.childBlocksLoading")}
        </div>
      )}

      {!loading && blocks.length === 0 && (
        <div className="rounded-xl border border-dashed border-border/80 bg-secondary/20 px-3 py-4 text-center text-xs text-muted-foreground">
          {t("subagent.childBlocksEmpty")}
        </div>
      )}

      {!loading && blocks.length > 0 && (
        <div className="space-y-2">
          {blocks.map((blk) => (
            <div
              key={blk.id}
              data-testid={`solir-subagent-child-block-${blk.id}`}
              className="space-y-1 rounded-xl border border-border/75 bg-background/70 px-3 py-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline" className="font-mono text-[10px]">
                  {blk.role}
                </Badge>
                <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                  {blk.title ?? blk.kind}
                </span>
              </div>
              <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-[12px] leading-relaxed text-foreground/90">
                {truncatePreview(blk.content)}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
