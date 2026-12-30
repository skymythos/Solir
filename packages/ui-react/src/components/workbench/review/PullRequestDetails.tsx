import { ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { CopyButton } from "../../ui/CopyButton";
import type { ReviewProps } from "./usePullRequest";
import { reviewStatus } from "./reviewLabels";

export function Branches({ m, pr }: ReviewProps) {
  const s = pr.status;
  if (!s) return null;
  const rows = [
    [m.t("pr.source"), s.headBranch],
    [m.t("pr.target"), s.baseBranch],
    [m.t("pr.repository"), pr.repository],
    [m.t("pr.head"), pr.head],
    [m.t("pr.link"), s.url],
  ] as const;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={m.t("pr.branches")}
          className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 font-mono text-muted-foreground hover:bg-secondary"
        >
          <span className="truncate">
            {s.baseBranch} ← {s.headBranch}
          </span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(22rem,85vw)] space-y-1 p-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex min-w-0 items-center gap-2 pl-1.5 text-xs">
            <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
            <code className="min-w-0 flex-1 truncate select-text" title={value}>
              {value}
            </code>
            <CopyButton content={value} label={m.t("pr.copyValue", { value })} />
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function Reviews({ m, pr }: ReviewProps) {
  if (!pr.reviewers.length)
    return <p className="text-xs text-muted-foreground">{m.t("pr.noReviewers")}</p>;
  return (
    <section className="space-y-2 border-t border-border/70 pt-3">
      <h3 className="font-medium">
        {m.t("pr.reviewers")} · {pr.reviewers.length}
      </h3>
      {pr.reviewers.map((r) => (
        <div className="flex min-w-0 items-center justify-between gap-3 text-xs" key={r.name}>
          <span className="truncate">@{r.name}</span>
          <span className="text-muted-foreground">{reviewStatus(m.t, r.state)}</span>
        </div>
      ))}
    </section>
  );
}
