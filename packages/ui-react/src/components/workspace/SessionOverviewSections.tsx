import { turnStatus } from "@solir/protocol";
import type { ReactNode } from "react";
import type { SessionThreadSummary } from "@solir/protocol";
import { ChevronDown, ChevronRight, EllipsisVertical } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { cn } from "../../lib/utils";
import { formatThreadRuntimeBadge } from "../../lib/threadOverviewModel";
import { ThreadStatusBadge } from "../ui/ThreadStatusBadge";

const DOT_TONES: Record<string, string> = {
  running: "bg-[var(--ok)]",
  failed: "bg-destructive",
  stopped: "bg-[var(--warn)]",
  stopping: "bg-[var(--warn)]",
  inspect: "bg-[var(--warn)]",
  no_changes: "bg-destructive",
  verified: "bg-[var(--ok)]",
  review: "bg-primary",
};

export function FlatOverviewRow({
  icon,
  label,
  active,
  inline,
  trailing,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  inline?: ReactNode;
  trailing?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2.5 text-left text-[13.5px] font-medium transition-colors",
        "text-foreground",
        active && "bg-accent",
        !active && "hover:bg-secondary/75"
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-2.5">
        <span className="inline-flex w-5 shrink-0 items-center justify-center text-muted-foreground">
          {icon}
        </span>
        <span className="truncate">{label}</span>
        {inline}
      </span>
      {trailing}
    </button>
  );
}

export function OverviewHeaderOverflow({
  pendingApprovals,
  onSideChat,
  onApprovals,
  onPlugins,
}: {
  pendingApprovals: number;
  onSideChat: () => void;
  onApprovals: () => void;
  onPlugins: () => void;
}) {
  const { t } = useI18n();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("workbench.quickMenu")}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
        >
          <EllipsisVertical className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={onSideChat}>{t("tabs.sideChat")}</DropdownMenuItem>
        <DropdownMenuItem onClick={onApprovals}>
          {t("workbench.approvals")}
          {pendingApprovals > 0 && ` (${pendingApprovals})`}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onPlugins}>{t("workbench.plugins")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThreadActivity({ thread }: { readonly thread: SessionThreadSummary }) {
  if (thread.added <= 0 && thread.deleted <= 0) return thread.employeeName || thread.cli;
  return (
    <>
      <span className="text-[var(--ok)]">+{thread.added}</span>
      <span className="text-destructive">-{thread.deleted}</span>
    </>
  );
}
export function ThreadsFooterSection({
  threads,
  expanded,
  pendingApprovals,
  onToggleExpand,
  onOpenApprovals,
  onOpenThread,
}: {
  threads: readonly SessionThreadSummary[];
  expanded: boolean;
  pendingApprovals: number;
  onToggleExpand: () => void;
  onOpenApprovals: () => void;
  onOpenThread: (th: SessionThreadSummary) => void;
}) {
  const { t } = useI18n();
  const hasRunning = threads.some((th) => th.status === turnStatus.running);

  return (
    <div className="border-t border-border/70 px-1.5 py-1.5">
      <div className="flex h-8.5 items-center justify-between gap-2 rounded-[10px] px-2.5 hover:bg-secondary/60">
        <button
          type="button"
          onClick={onToggleExpand}
          className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-[12.5px] font-medium text-muted-foreground"
        >
          <span className="truncate">{t("sessionOverview.threads")}</span>
          <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums">
            {threads.length}
          </span>
          {hasRunning && <span className="size-1.5 rounded-full bg-[var(--ok)]" />}
        </button>

        <div className="flex items-center gap-1">
          {pendingApprovals > 0 && (
            <button
              type="button"
              onClick={onOpenApprovals}
              className="cursor-pointer rounded-full bg-[var(--warn)]/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--warn)]"
            >
              {pendingApprovals}
            </button>
          )}
          {threads.length > 0 && (
            <button
              type="button"
              aria-label={t("sessionOverview.threads")}
              onClick={onToggleExpand}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              {expanded && <ChevronDown className="size-3" />}
              {!expanded && <ChevronRight className="size-3" />}
            </button>
          )}
        </div>
      </div>

      {threads.length > 0 && expanded && (
        <div className="mt-0.5 max-h-40 space-y-0.5 overflow-y-auto">
          {threads.map((th) => (
            <button
              key={th.id}
              type="button"
              title={formatThreadRuntimeBadge(th.cli, th.model, th.effort)}
              onClick={() => onOpenThread(th)}
              className="flex h-7.5 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs text-foreground transition-colors hover:bg-secondary/75"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    "inline-block size-1.5 shrink-0 rounded-full",
                    DOT_TONES[th.status] ?? "bg-muted-foreground/60"
                  )}
                />
                <span className="truncate">{th.title}</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                {th.status !== turnStatus.done && th.status !== turnStatus.running && (
                  <ThreadStatusBadge status={th.status} />
                )}
                <ThreadActivity thread={th} />
                <ChevronRight className="size-3 text-muted-foreground/60" />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
