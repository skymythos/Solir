import { Columns2, GitPullRequest, RefreshCw, Rows2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import type { DiffViewMode } from "../../primitives/diffPatch";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { useState } from "react";
import { PullRequestStatusCard } from "./PullRequestStatusCard";
import { WorkbenchUtilityStrip } from "./WorkbenchUtilityStrip";

function viewModeButtonClass(active: boolean): string {
  if (active) return "bg-accent text-foreground";
  return "text-muted-foreground hover:text-foreground";
}

function DiffModeToggle({
  viewMode,
  onChange,
}: {
  readonly viewMode: DiffViewMode;
  readonly onChange: (mode: DiffViewMode) => void;
}) {
  const { t } = useI18n();
  return (
    <fieldset aria-label={t("diff.viewModeAria")} className="m-0 inline-flex items-center gap-0.5">
      <button
        type="button"
        data-testid="solir-diff-mode-unified"
        aria-label={t("diff.modeUnified")}
        title={t("diff.modeUnified")}
        aria-pressed={viewMode === "unified"}
        onClick={() => onChange("unified")}
        className={cn(
          "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent",
          viewModeButtonClass(viewMode === "unified")
        )}
      >
        <Rows2 className="size-3.5" />
      </button>
      <button
        type="button"
        data-testid="solir-diff-mode-split"
        aria-label={t("diff.modeSplit")}
        title={t("diff.modeSplit")}
        aria-pressed={viewMode === "split"}
        onClick={() => onChange("split")}
        className={cn(
          "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent",
          viewModeButtonClass(viewMode === "split")
        )}
      >
        <Columns2 className="size-3.5" />
      </button>
    </fieldset>
  );
}

export function DiffToolbar({
  viewMode,
  setViewMode,
  clearFilter,
}: {
  readonly viewMode: DiffViewMode;
  readonly setViewMode: (mode: DiffViewMode) => void;
  readonly clearFilter?: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const count = useSlice((s) => s.diffs.length);
  const [showPr, setShowPr] = useState<boolean>();
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          {t("diff.filesCount", { count })}
        </span>
        <div className="flex items-center gap-0.5">
          <WorkbenchUtilityStrip tabKind="diff" />
          {activeProjectId && (
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("pr.cardTitle")}
              aria-label={t("pr.cardTitle")}
              aria-expanded={Boolean(showPr)}
              onClick={() => setShowPr(!showPr)}
              className="aria-expanded:bg-accent aria-expanded:text-foreground"
            >
              <GitPullRequest />
            </Button>
          )}
          <span className="mx-1 h-4 border-l border-border" aria-hidden="true" />
          <DiffModeToggle viewMode={viewMode} onChange={setViewMode} />
          {clearFilter && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={clearFilter}
            >
              {t("maas.filterAll")}
            </Button>
          )}
          {activeProjectId && (
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("diff.refreshAria")}
              aria-label={t("diff.refreshAria")}
              onClick={() =>
                void dispatch({ kind: "project.refreshDiff", projectId: activeProjectId })
              }
            >
              <RefreshCw className="size-3" />
            </Button>
          )}
        </div>
      </div>
      {activeProjectId && showPr !== undefined && (
        <div
          key={activeProjectId}
          hidden={!showPr}
          className="solir-thin-scroll max-h-[50%] shrink-0 overflow-y-auto"
        >
          <PullRequestStatusCard />
        </div>
      )}
    </>
  );
}
