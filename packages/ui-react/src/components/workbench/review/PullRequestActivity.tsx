import { reviewTime } from "./reviewLabels";
import { useMemo, useState } from "react";
import { CircleDot, GitCommitHorizontal, Search } from "lucide-react";
import { MarkdownContent } from "../../MarkdownContent";
import { Comment } from "./PullRequestComment";
import { Discussion } from "./PullRequestThreads";
import {
  activityRows,
  groups,
  matchesActivity,
  type ActivityGroup,
  type ActivityRow,
} from "./reviewActivity";
import { reviewLink, type ReviewProps } from "./usePullRequest";

function Activity({
  m,
  pr,
  row,
  searching,
}: ReviewProps & { row: ActivityRow; searching: boolean }) {
  const content = row.content;
  if (content.type === "thread")
    return <Discussion thread={content.thread} m={m} pr={pr} reveal={searching} />;
  if (content.type === "comment")
    return (
      <div className="rounded-xl border border-border/75">
        <Comment m={m} pr={pr} item={content.item} />
      </div>
    );
  if (content.type === "description")
    return (
      <div className="space-y-2 rounded-xl border border-border/75 p-3 text-[13px] select-text [&_p]:text-[13px]">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {m.t("pr.description")} · @{pr.author}
        </div>
        <MarkdownContent content={pr.body} />
      </div>
    );
  let Icon = CircleDot;
  if (content.type === "commit") Icon = GitCommitHorizontal;
  const { event, label } = content;
  const href = reviewLink(event.url);
  return (
    <div className="flex items-start gap-2 px-2 text-[13px]">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="min-w-0 truncate font-medium">{event.author}</span>
          <time className="shrink-0 text-muted-foreground" dateTime={row.date}>
            {reviewTime(m.locale, row.date)}
          </time>
        </div>
        <div className="select-text [overflow-wrap:anywhere]">
          {href && (
            <a className="hover:underline" href={href} target="_blank" rel="noreferrer">
              {label}
            </a>
          )}
          {!href && label}
        </div>
      </div>
    </div>
  );
}

export function PullRequestActivity({ m, pr }: ReviewProps) {
  const { t } = m;
  const [group, filter] = useState<ActivityGroup>("all");
  const [query, search] = useState("");
  const [resolved, showResolved] = useState(false);
  const rows = useMemo(() => activityRows(pr, t), [pr, t]);
  const needle = query.trim().toLowerCase();
  const filtered = rows.filter((row) =>
    matchesActivity(row, { group, query: needle, resolved, reply: m.view?.reply?.threadId })
  );
  const pick = (value: string) => filter(groups.find(([id]) => id === value)?.[0] ?? "all");
  return (
    <section className="space-y-3">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-secondary/60 px-2">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="search"
            value={query}
            className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none"
            aria-label={t("pr.searchActivity")}
            placeholder={t("pr.searchActivity")}
            onChange={(e) => search(e.currentTarget.value)}
          />
        </div>
        <select
          className="h-8 max-w-[45%] cursor-pointer rounded-lg bg-secondary/60 px-2 text-xs"
          aria-label={t("pr.activityFilter")}
          value={group}
          onChange={(e) => pick(e.currentTarget.value)}
        >
          {groups.map(([id, key]) => (
            <option value={id} key={id}>
              {t(key)}
            </option>
          ))}
        </select>
      </div>
      {pr.threads.some((x) => x.resolved) && (
        <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={resolved}
            onChange={(e) => showResolved(e.currentTarget.checked)}
          />
          {t("pr.showResolved")}
        </label>
      )}
      {filtered.map((row) => (
        <Activity m={m} pr={pr} key={row.id} row={row} searching={!!needle} />
      ))}
      {!filtered.length && (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("pr.noActivity")}</p>
      )}
    </section>
  );
}
