import { commitWidth } from "@solir/protocol";
import { useCallback, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, LoaderCircle } from "lucide-react";
import { readPrRevision } from "@solir/stave";
import { useStaveGraph } from "../../../primitives/StaveContext";
import { useWorkspaceRead } from "../../../primitives/useWorkspaceRead";
import type { ReviewProps } from "./usePullRequest";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuSeparator,
} from "../../ui/dropdown-menu";
import { ToolItem } from "../../ui/ToolChrome";

type Selection = ReviewProps & { sha: string };
function Stats({ pr }: Pick<ReviewProps, "pr">) {
  const added = pr.files.reduce((sum, row) => sum + row.additions, 0);
  const deleted = pr.files.reduce((sum, row) => sum + row.deletions, 0);
  return (
    <span className="inline-flex gap-1 pl-2 font-mono text-[11px]">
      <span className="text-[var(--ok)]">+{added}</span>
      <span className="text-destructive">−{deleted}</span>
    </span>
  );
}

export function PrVersionPicker({
  m,
  pr,
  sha,
  select,
}: Selection & { select: (sha: string) => void }) {
  const [commits, show] = useState(false);
  const { t } = m;
  return (
    <DropdownMenu modal={false} onOpenChange={() => show(false)}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("repo.prVersion")}
          className="flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-foreground hover:bg-accent"
        >
          {!sha && t("repo.allPr")}
          {!sha && <Stats pr={pr} />}
          {sha && (
            <span title={sha}>
              {t("repo.prCommit")} <code>{sha.slice(0, commitWidth.short)}</code>
            </span>
          )}
          <ChevronDown size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="solir-thin-scroll max-h-80 max-w-[min(92vw,360px)] overflow-auto"
      >
        {!commits && (
          <>
            <ToolItem checked={!sha} run={() => select("")}>
              {t("repo.allPr")}
              <Stats pr={pr} />
            </ToolItem>
            <DropdownMenuSeparator />
            <ToolItem keepOpen disabled={!pr.commits.length} run={() => show(true)}>
              {t("repo.commits")}
              <ChevronRight className="ms-2 inline" />
            </ToolItem>
          </>
        )}
        {commits && (
          <>
            <ToolItem keepOpen run={() => show(false)} icon={<ChevronLeft />}>
              {t("repo.commits")}
            </ToolItem>
            <DropdownMenuSeparator />
            {pr.commits.map((c) => (
              <ToolItem
                key={c.sha}
                checked={c.sha === sha}
                disabled={!c.parentSha}
                run={() => select(c.sha)}
              >
                <span
                  className="flex max-w-72 items-center gap-1.5"
                  title={(c.parentSha && c.title) || t("repo.parentMissing")}
                >
                  <code className="text-muted-foreground">{c.sha.slice(0, commitWidth.short)}</code>
                  <span className="truncate">{c.title}</span>
                </span>
              </ToolItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PrCommitFiles({
  m,
  pr,
  sha,
  children,
}: Selection & { children: (pr: ReviewProps["pr"]) => ReactNode }) {
  const graph = useStaveGraph();
  const read = useCallback(() => readPrRevision(graph, pr, sha), [graph, pr, sha]);
  const { mount, data, failed, retry } = useWorkspaceRead(pr.revision + sha, read);
  const { t } = m;
  return (
    <div className="space-y-2" ref={mount}>
      {!data && !failed && (
        <LoaderCircle aria-label={t("activity.loading")} className="mx-auto size-4 animate-spin" />
      )}
      {failed && (
        <div role="alert" className="space-y-2 p-3 text-xs text-muted-foreground">
          <p>{t("repo.unavailable")}</p>
          <button
            type="button"
            className="cursor-pointer text-foreground underline"
            onClick={retry}
          >
            {t("repo.retry")}
          </button>
        </div>
      )}
      {data?.partial && <p className="text-xs text-muted-foreground">{t("pr.partial")}</p>}
      {data && children(data)}
    </div>
  );
}
