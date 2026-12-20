import { ArrowDown, ArrowUp, ChevronDown, GitBranch } from "lucide-react";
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
      <GitBranch className="size-3 shrink-0 text-primary" />
      <span className="truncate">{currentBranch}</span>
      <AheadBehindPill ahead={status?.ahead ?? 0} behind={status?.behind ?? 0} />
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
    </>
  );
}

export function GitBranchPopover({ status }: { readonly status: GitStatusSummary }) {
  const { t } = useI18n();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="solir-git-branch-trigger"
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-xs hover:bg-foreground/[0.06]"
        >
          <BranchTriggerLabel status={status} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2 p-3">
        <div className="flex justify-between gap-2 text-xs">
          <span>{t("diff.filesCount", { count: status.files.length })}</span>
          <code className="text-muted-foreground">{status.headSha.slice(0, 10)}</code>
        </div>
        <GitChangesList files={status.files} />
      </PopoverContent>
    </Popover>
  );
}
