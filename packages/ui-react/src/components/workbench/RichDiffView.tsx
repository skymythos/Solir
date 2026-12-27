import { currentSources } from "@solir/stave";
import { useSlice } from "../../primitives/StaveContext";
import { RepositoryChanges } from "./RepositoryChanges";
import { RootPicker } from "./RootPicker";
import { FileDiff, Loader2 } from "lucide-react";
import { useI18n, type MessageKey } from "../../i18n";
import { ScrollArea } from "../ui/primitives";
import { DiffReviewNoteTray } from "./DiffReviewNoteTray";
import { ReviewPatchCard } from "./ReviewPatchCard";
import { ReviewNavigation } from "./ReviewControls";
import { DiffToolbar } from "./DiffToolbar";
import { FindInFiles } from "./FindInFiles";
import { WorkspaceTree } from "./WorkspaceTree";
import { ToolFind } from "../ui/ToolFind";
import { useReview, type Review } from "./useReview";

function emptyTitle(m: Review): MessageKey {
  if (m.phase === "unavailable") return "review.noVersion";
  if (["turn", "last-turn"].includes(m.source) && m.phase === "ready") return "review.noTurn";
  if (m.phase === "failed") return "review.failed";
  if (m.phase === "unsupported") return "review.unsupported";
  if (m.isRepo === false) return "review.notGit";
  if (m.source === "staged") return "review.noneStaged";
  if (m.source === "unstaged") return "review.noneUnstaged";
  if (m.source === "branch") return "review.noneBranch";
  return "diff.emptyTitle";
}

function ReviewContent({ m }: { m: Review }) {
  const { t } = useI18n();
  if (m.phase === "loading" && !m.visible.length)
    return (
      <output className="m-auto flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {t("review.loading")}
      </output>
    );
  if (!m.visible.length)
    return (
      <div className="m-auto flex max-w-xs flex-col items-center gap-2 p-5 text-center text-xs text-muted-foreground">
        <FileDiff className="size-6" />
        <p className="font-medium text-foreground">{t(emptyTitle(m))}</p>
        {m.phase === "ready" && m.source === "session" && m.isRepo !== false && (
          <p>{t("diff.emptyDesc")}</p>
        )}
        {m.projectId && (
          <button
            type="button"
            onClick={m.refresh}
            className="cursor-pointer rounded-lg bg-secondary px-3 py-1.5 hover:text-foreground"
          >
            {t("tool.reload")}
          </button>
        )}
      </div>
    );
  return (
    <ScrollArea
      key={m.key + ":" + m.path}
      viewportRef={m.viewport}
      className="min-h-0 min-w-0 flex-1"
    >
      <div className="space-y-2.5 p-2.5 pb-4">
        {m.visible.map((file) => (
          <ReviewPatchCard key={file.path} m={m} file={file} />
        ))}
      </div>
    </ScrollArea>
  );
}

function RetainedChanges({ m }: { m: Review }) {
  const { t } = useI18n();
  if (m.phase === "ready" || !m.visible.length) return null;
  return (
    <output className="flex items-center gap-2 bg-secondary/60 px-3 py-1.5 text-xs text-muted-foreground">
      {m.phase === "loading" && (
        <>
          <Loader2 className="size-3.5 animate-spin" />
          {t("review.loading")}
        </>
      )}
      {m.phase !== "loading" && (
        <>
          {t(emptyTitle(m))}
          <button
            type="button"
            className="cursor-pointer text-foreground underline"
            onClick={m.refresh}
          >
            {t("tool.retry")}
          </button>
        </>
      )}
    </output>
  );
}

export function RichDiffView({ focusPath }: { focusPath?: string }) {
  const { t } = useI18n();
  const m = useReview(focusPath);
  const sources = useSlice(currentSources);
  const root = m.options.repository;
  if (root === "all") return <RepositoryChanges choose={m.changeRepository} />;
  if (root && sources?.status === "ready" && !sources.roots.slice(1).some((s) => s.key === root))
    return (
      <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
        <RootPicker compare={m.changeRepository} />
        {t("repo.missing")}
      </div>
    );
  return <RepositoryReview m={m} />;
}
function RepositoryReview({ m }: { m: Review }) {
  const { t } = useI18n();
  return (
    <div
      ref={m.keys}
      data-testid="solir-rich-diff-view"
      className="@container flex h-full min-h-0 flex-col"
    >
      <DiffToolbar m={m} />
      <FindInFiles model={m.projectSearch} />
      {!m.historical && <DiffReviewNoteTray m={m} />}
      <RetainedChanges m={m} />
      <div className="relative flex min-h-0 flex-1" ref={m.read}>
        <div ref={m.measure} className="relative flex min-w-0 flex-1 flex-col">
          <ToolFind
            find={m.find}
            label={t("tool.findDiff")}
            onFindFiles={(!m.historical && m.projectSearch.show) || undefined}
            result={m.matches}
            onClose={() => m.find.close()}
            className="my-2 me-4 max-w-[calc(100%-32px)] shrink-0 self-end"
          />
          {!m.large && m.narrow && m.path && m.files.length > 1 && (
            <div className="flex justify-end px-2 pt-2">
              <ReviewNavigation m={m} />
            </div>
          )}
          {m.large && (
            <output className="flex items-center justify-between gap-1 px-3 pt-2 text-xs text-muted-foreground">
              <span className="min-w-0 truncate" title={t("review.large")}>
                {t("review.large")}
              </span>
              <ReviewNavigation m={m} />
            </output>
          )}
          <ReviewContent m={m} />
        </div>
        {m.options.tree && (
          <WorkspaceTree
            searchFiles={m.projectSearch.show}
            diffs={m.files}
            path={m.path}
            changes
            onSelect={(path, review) => {
              if (review) return m.select(path);
              m.open(path);
            }}
          />
        )}
      </div>
    </div>
  );
}
