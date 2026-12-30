import { commitWidth } from "@solir/protocol";
import { reviewStatus } from "./reviewLabels";
import { useState } from "react";
import { ExternalLink, GitPullRequest, Loader2, RefreshCw } from "lucide-react";
import { Checks, failedCheck } from "./PullRequestChecks";
import { cn } from "../../../lib/utils";
import { MarkdownContent } from "../../MarkdownContent";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/CopyButton";
import { PullRequestActivity } from "./PullRequestActivity";
import { Branches, Reviews } from "./PullRequestDetails";
import { Files } from "./PullRequestFiles";
import {
  prLabel,
  reviewLink,
  usePullRequest,
  type ReviewProps,
  type ReviewModel,
} from "./usePullRequest";

function Overview({ m, pr }: ReviewProps) {
  const status = pr.status;
  const checks = status?.checks ?? [];
  return (
    <section className="min-w-0 space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>@{pr.author}</span>
        {status?.reviewDecision && (
          <span className="lowercase">· {reviewStatus(m.t, status.reviewDecision)}</span>
        )}
        <span className="font-mono">{pr.head.slice(0, commitWidth.standard)}</span>
      </div>
      <div className="select-text [&_p]:text-[13px]">
        <MarkdownContent content={pr.body || m.t("pr.noDescription")} />
      </div>
      <Reviews m={m} pr={pr} />
      {checks.length > 0 && (
        <details className="border-t border-border/70 pt-3" open={checks.some(failedCheck)}>
          <summary className="mb-2 cursor-pointer font-medium">
            {m.t("pr.checks")} · {checks.length}
          </summary>
          <Checks m={m} pr={pr} />
        </details>
      )}
    </section>
  );
}

const sections = [
  { id: "overview", label: "pr.overview", body: Overview },
  { id: "checks", label: "pr.checks", body: Checks },
  { id: "comments", label: "pr.activity", body: PullRequestActivity },
  { id: "files", label: "pr.files", body: Files },
] as const;

function ReviewDetails({ m, pr }: ReviewProps) {
  const [selected, setSelected] = useState<(typeof sections)[number]["id"]>("overview");
  const { t } = m;
  const s = pr.status;
  if (!s?.hasPr)
    return <p className="p-8 text-center text-sm text-muted-foreground">{t("pr.noPrYet")}</p>;
  const counts = {
    overview: 0,
    comments: pr.events.length + pr.comments.length + pr.threads.filter((x) => !x.resolved).length,
    checks: s.checks.length,
    files: pr.files.length,
  };
  const Body = sections.find((x) => x.id === selected)?.body ?? Overview;
  return (
    <>
      <header className="space-y-2 px-2 pt-1.5">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-base leading-snug font-semibold text-balance">
            {s.title} <span className="text-muted-foreground">#{s.number}</span>
          </h2>
          <a
            href={reviewLink(s.url)}
            aria-label={t("pr.onGitHub")}
            target="_blank"
            rel="noreferrer"
            title={t("pr.onGitHub")}
            className="rounded-lg p-1 text-muted-foreground hover:bg-secondary"
          >
            <ExternalLink className="size-4" />
          </a>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <span className="rounded-full bg-secondary px-2 py-0.5 lowercase">
            {reviewStatus(t, s.state)}
          </span>
          {s.isDraft && t("pr.draftBadge")}
          <Branches m={m} pr={pr} />
        </div>
      </header>
      <nav className="solir-thin-scroll flex shrink-0 overflow-x-auto border-b border-border/60">
        {sections.map((x) => (
          <button
            key={x.id}
            type="button"
            aria-pressed={x.id === selected}
            onClick={() => setSelected(x.id)}
            className="flex shrink-0 cursor-pointer items-center gap-1 border-b-2 border-transparent px-2 py-2 text-[13px] whitespace-nowrap text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
          >
            {t(x.label)}
            {counts[x.id] > 0 && (
              <span className="text-xs text-muted-foreground tabular-nums">{counts[x.id]}</span>
            )}
          </button>
        ))}
      </nav>
      <div
        key={selected}
        className="solir-thin-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pt-3 pb-6"
      >
        {pr.partial && (
          <a
            href={reviewLink(s.url)}
            className="mb-2 block text-xs text-muted-foreground underline"
            target="_blank"
            rel="noreferrer"
          >
            {t("pr.partial")}
          </a>
        )}
        <Body m={m} pr={pr} />
      </div>
    </>
  );
}
const problems = {
  changed: "pr.changed",
  unknown: "pr.unknown",
  denied: "pr.denied",
  failed: "pr.failed",
} as const;
const confirmed = {
  resolve: "pr.resolved",
  reopen: "pr.reopened",
  reply: "pr.posted",
  load: "activity.loading",
} as const;
function ReviewStatus({ m }: { readonly m: ReviewModel }) {
  const { view, t } = m;
  if (view?.problem)
    return (
      <p role="alert" className="p-2 text-[13px] text-destructive">
        {t(problems[view.problem])}
      </p>
    );
  if (view?.confirmed)
    return (
      <output className="px-2 text-xs text-[var(--ok)]">{t(confirmed[view.confirmed])}</output>
    );
  return null;
}

function DetachedReply({ m }: { m: ReviewModel }) {
  const { view, t } = m;
  const reply = view?.reply;
  if (!reply || view.data?.threads.some((x) => x.id === reply.threadId)) return null;
  return (
    <section className="mx-2 space-y-1 rounded-xl border border-border p-2 text-xs">
      <div role="alert" className="text-muted-foreground">
        {t("pr.detached")}
      </div>
      <p className="solir-thin-scroll max-h-24 overflow-auto whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
        {reply.body}
      </p>
      <div className="flex items-center justify-end gap-1">
        <CopyButton content={reply.body} />
        <Button
          size="sm"
          variant="ghost"
          disabled={!!view.pending}
          onClick={() => m.run("cancel", reply.threadId)}
        >
          {t("pr.discardDraft")}
        </Button>
      </div>
    </section>
  );
}

export function PullRequestTab() {
  const m = usePullRequest();
  const { t, view } = m;
  if (!m.project)
    return <p className="m-auto p-4 text-sm text-muted-foreground">{t("pr.newProject")}</p>;
  if (m.unavailable)
    return <p className="m-auto p-4 text-sm text-muted-foreground">{t("pr.denied")}</p>;
  return (
    <section
      ref={m.load}
      data-testid="solir-pull-request"
      className="flex min-h-0 flex-1 flex-col gap-1"
    >
      <ReviewHeader m={m} />
      <ReviewStatus m={m} />
      <DetachedReply m={m} />
      {view?.data && <ReviewDetails m={m} pr={view.data} key={prLabel(view.data)} />}
    </section>
  );
}

function ReviewHeader({ m }: { m: ReviewModel }) {
  const { t, view } = m;
  let Icon = RefreshCw;
  if (view?.pending) Icon = Loader2;
  return (
    <div className="flex items-center gap-2 pl-2 text-xs text-muted-foreground">
      <GitPullRequest className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">{view?.data?.repository || t("activity.pr")}</span>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={!!view?.pending}
        aria-label={t("pr.refreshAria")}
        onClick={m.refresh}
      >
        <Icon className={cn("size-3.5", view?.pending && "animate-spin")} />
      </Button>
    </div>
  );
}
