import { PrVersionPicker, PrCommitFiles } from "./PullRequestVersion";
import { lazy, Suspense, useMemo, useState } from "react";
import type { GitHubReviewFile, GitHubReviewThread } from "@solir/protocol";
import { ChevronDown, ExternalLink, FileCode2, MessageCircle } from "lucide-react";
import { cn } from "../../lib/utils";
import {
  parseUnifiedPatch,
  type ParsedDiffLine,
  type DiffViewMode,
} from "../../primitives/diffPatch";
import { Discussion } from "./PullRequestThreads";
import { reviewLink, type ReviewProps } from "./usePullRequest";
import { ToolButton } from "./ToolChrome";

const DiffRenderer = lazy(() => import("../../primitives/DiffRenderer"));

type FileProps = ReviewProps & { file: GitHubReviewFile; mode: DiffViewMode };
type DiscussionMap = Map<string, GitHubReviewThread[]>;

function anchor(lines: readonly ParsedDiffLine[], thread: GitHubReviewThread) {
  if (thread.outdated || !thread.line) return;
  if (thread.leftSide) return lines.find((x) => x.oldLine === thread.line);
  return lines.find((x) => x.newLine === thread.line);
}

function anchorComments(lines: readonly ParsedDiffLine[], threads: GitHubReviewThread[]) {
  const inline: DiscussionMap = new Map();
  const others: GitHubReviewThread[] = [];
  for (const thread of threads) {
    const owner = anchor(lines, thread);
    if (!owner) {
      others.push(thread);
      continue;
    }
    const items = inline.get(owner.id) ?? [];
    items.push(thread);
    inline.set(owner.id, items);
  }
  return { inline, others };
}

function Patch({ m, pr, file, mode, threads }: FileProps & { threads: GitHubReviewThread[] }) {
  const { t } = m;
  const lines = useMemo(() => parseUnifiedPatch(file.path, file.patch), [file]);
  const { inline, others } = anchorComments(lines, threads);
  const loading = <p className="p-3 text-xs text-muted-foreground">{t("activity.loading")}</p>;
  const renderInline = (line: ParsedDiffLine) => {
    const related = inline.get(line.id);
    if (!related) return null;
    return (
      <div className="space-y-2 px-2 py-2 font-sans">
        {related.map((thread) => (
          <Discussion inline key={thread.id} m={m} pr={pr} thread={thread} />
        ))}
      </div>
    );
  };
  if (!pr.filesLoaded && !m.view?.problem) return loading;
  return (
    <>
      <Suspense fallback={loading}>
        <DiffRenderer
          filePath={file.path}
          patch={file.patch}
          prepared={lines}
          viewMode={mode}
          wrap
          words
          renderInlineComposer={renderInline}
          emptyLabel={t("pr.noPatch")}
        />
      </Suspense>
      {others.map((thread) => (
        <div className="p-2" key={thread.id}>
          <Discussion m={m} pr={pr} thread={thread} />
        </div>
      ))}
    </>
  );
}

function ChangedFile({ initial, ...props }: FileProps & { initial: boolean }) {
  const { m, pr, file } = props;
  const threads = pr.threads.filter(
    (x) => x.path === file.path || (file.previousPath && x.path === file.previousPath)
  );
  const [open, expand] = useState(initial || threads.some((x) => x.id === m.view?.reply?.threadId));
  let title = file.path;
  if (file.previousPath) title = file.previousPath + " → " + file.path;
  return (
    <article
      data-pr-file={file.path}
      className="min-w-0 overflow-hidden rounded-xl border border-border/75"
    >
      <header className="flex min-w-0 items-center gap-1 bg-secondary/30 pr-1">
        <button
          type="button"
          title={title}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 p-2.5 text-left font-mono text-xs hover:bg-secondary"
          onClick={() => expand(!open)}
        >
          <ChevronDown
            className={cn("size-3.5 shrink-0 text-muted-foreground", !open && "-rotate-90")}
          />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {threads.length > 0 && (
            <span
              title={m.t("pr.comments")}
              className="flex items-center gap-1 text-muted-foreground"
            >
              <span className="sr-only">{m.t("pr.comments")}</span>
              <MessageCircle className="size-3" />
              {threads.length}
            </span>
          )}
          <span className="text-[var(--ok)]">+{file.additions}</span>
          <span className="text-destructive">−{file.deletions}</span>
        </button>
        {!pr.commitSha && file.change !== "removed" && (
          <ToolButton label={m.t("pr.viewLocal")} onClick={() => m.open(file.path)}>
            <FileCode2 />
          </ToolButton>
        )}
      </header>
      {open && <Patch {...props} threads={threads} />}
    </article>
  );
}

function Patches({ m, pr, mode }: ReviewProps & { mode: DiffViewMode }) {
  if (!pr.files.length)
    return <p className="py-8 text-center text-sm text-muted-foreground">{m.t("pr.noChanges")}</p>;
  return (
    <>
      {pr.files.map((file, index) => (
        <ChangedFile key={file.path} m={m} pr={pr} file={file} mode={mode} initial={index === 0} />
      ))}
    </>
  );
}
export function Files(props: ReviewProps) {
  return <FileComparison key={props.pr.revision} {...props} />;
}
function FileComparison({ m, pr }: ReviewProps) {
  const [mode, changeMode] = useState<DiffViewMode>("unified");
  const [sha, select] = useState("");
  const url = prUrl(pr, sha);
  let mount;
  if (!sha) mount = m.loadFiles;
  return (
    <section ref={mount} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 pb-1 text-xs text-muted-foreground">
        <PrVersionPicker m={m} pr={pr} sha={sha} select={select} />
        <select
          className="h-7 cursor-pointer rounded-md bg-secondary px-1.5"
          aria-label={m.t("pr.diffMode")}
          value={mode}
          onChange={(e) => {
            if (e.target.value === "split") return changeMode("split");
            changeMode("unified");
          }}
        >
          <option value="unified">{m.t("diff.modeUnified")}</option>
          <option value="split">{m.t("diff.modeSplit")}</option>
        </select>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 hover:underline"
          >
            {m.t("pr.fullDiff")}
            <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      {!sha && <Patches m={m} pr={pr} mode={mode} />}
      {sha && (
        <PrCommitFiles key={sha} m={m} pr={pr} sha={sha}>
          {(data) => <Patches m={m} pr={data} mode={mode} />}
        </PrCommitFiles>
      )}
    </section>
  );
}

function prUrl(pr: ReviewProps["pr"], sha: string) {
  const url = reviewLink(pr.status?.url ?? "");
  if (!url) return;
  if (sha) return url + "/commits/" + sha;
  return url + "/files";
}
