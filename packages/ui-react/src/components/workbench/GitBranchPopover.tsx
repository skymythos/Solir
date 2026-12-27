import { commitWidth } from "@solir/protocol";
import { useRef, useState, type ReactNode } from "react";
import { CommitForm } from "./GitCommitForm";
import { useTabMenu } from "../ui/useTabMenu";
import type { Review } from "./useReview";
import { cn } from "../../lib/utils";
import { ArrowDown, ArrowUp, ChevronDown, GitBranch, GitCommitHorizontal } from "lucide-react";
import type { GitStatusSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { GitChangesList } from "./GitChangesList";
function AheadBehindPill({ ahead, behind }: { readonly ahead: number; readonly behind: number }) {
  if (ahead <= 0 && behind <= 0) return null;
  return (
    <span
      data-testid="solir-git-ahead-behind"
      className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground"
    >
      {ahead > 0 && (
        <span className="inline-flex items-center">
          <ArrowUp className="size-2.5" />
          {ahead}
        </span>
      )}
      {behind > 0 && (
        <span className="inline-flex items-center">
          <ArrowDown className="size-2.5" />
          {behind}
        </span>
      )}
    </span>
  );
}

function BranchTriggerLabel({ status }: { readonly status: GitStatusSummary | null }) {
  const { t } = useI18n();
  const currentBranch = status?.branch || t("git.detachedHead");
  return (
    <>
      <span className="truncate">{currentBranch}</span>
      <AheadBehindPill ahead={status?.ahead ?? 0} behind={status?.behind ?? 0} />
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
    </>
  );
}

interface Props {
  readonly status: GitStatusSummary;
  readonly compact: boolean;
  readonly m: Review;
  readonly children: ReactNode;
}
function CommitOption({ m, show }: { m: Review; show: () => void }) {
  const { t } = useI18n();
  const count = m.status?.files.length ?? 0;
  if (!m.privateCopy || m.source === "branch") return null;
  if (!m.writable && !m.busy)
    return (
      <output className="block px-1 text-xs text-muted-foreground">{t("review.readOnly")}</output>
    );
  return (
    <button
      type="button"
      title={(count && t("git.commit")) || t("review.noCommitFiles")}
      disabled={m.busy || !count}
      onClick={show}
      className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-[13px] hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:opacity-50"
    >
      <GitCommitHorizontal className="size-4" />
      {t("git.commit")}
      <span className="ms-auto shrink-0 text-xs text-muted-foreground">
        {t("diff.filesCount", { count })}
      </span>
    </button>
  );
}

export function GitBranchPopover({ status, compact, m, children }: Props) {
  const { t } = useI18n();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useTabMenu();
  const [open, toggle] = useState(false);
  const [editing, edit] = useState(false);
  function show() {
    toggle(false);
    edit(true);
  }
  return (
    <>
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger asChild>
          <button
            type="button"
            ref={trigger}
            data-testid="solir-git-branch-trigger"
            aria-label={t("review.git")}
            title={status.branch || t("git.detachedHead")}
            className="inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-1.5 font-mono text-xs hover:bg-foreground/[0.06]"
          >
            <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
            <span
              className={cn(
                "ms-1.5 flex min-w-0 items-center gap-1.5 @max-[478px]:hidden",
                compact && "@max-[680px]:hidden"
              )}
            >
              <BranchTriggerLabel status={status} />
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          {...menu}
          align="start"
          className="solir-thin-scroll max-h-[min(75vh,var(--radix-popover-content-available-height))] w-[min(21rem,92vw)] space-y-1.5 overflow-auto p-2"
        >
          <div className="flex items-center gap-2 px-1.5 py-1 text-xs text-muted-foreground">
            <GitBranch className="size-3.5 shrink-0" />
            <code className="me-auto truncate" title={status.branch}>
              {status.branch || t("git.detachedHead")}
            </code>
            <code className="shrink-0">{status.headSha.slice(0, commitWidth.standard)}</code>
          </div>
          <CommitOption m={m} show={show} />
          <GitChangesList files={status.files} />
          {children}
        </PopoverContent>
      </Popover>
      <CommitForm m={m} open={editing} close={() => edit(false)} trigger={trigger} />
    </>
  );
}
