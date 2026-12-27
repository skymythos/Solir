import { RootPicker } from "./RootPicker";
import { useMemo, useState } from "react";
import { Columns2, GitPullRequest, Rows2, Search } from "lucide-react";
import { useI18n, type MessageKey } from "../../i18n";
import { applyCommand } from "../../primitives/diffReview";
import { DropdownMenuSeparator } from "../ui/dropdown-menu";
import { PullRequestStatusCard } from "./review/PullRequestStatusCard";
import { WorkbenchUtilityStrip } from "./WorkbenchUtilityStrip";
import { ReviewSourceMenu, ReviewNavigation, DiscardChanges } from "./ReviewControls";
import { ToolBar, ToolButton, ToolItem, ToolMenu, TreeButton } from "../ui/ToolChrome";
import { GitControlBar } from "./GitControlBar";
import { inIndex, inWorktree, type Review } from "./useReview";

const switches = [
  ["wrap", "tool.wrap", true],
  ["wordDiff", "review.words", true],
  ["rich", "review.rich", false],
  ["hideImports", "review.imports", false],
  ["ignoreWhitespace", "review.whitespace", false],
  ["fullContext", "review.full", false],
] as const;

function BulkActions({ m }: { m: Review }) {
  const { t } = useI18n();
  if (!m.writable || !m.status || m.source === "branch") return null;
  const paths = new Set(m.files.map((file) => file.path));
  const known = m.status.files.filter((file) => paths.has(file.path));
  const staged = known.filter(inIndex).map((file) => file.path);
  const changed = known.filter(inWorktree);
  const unstaged = changed.map((file) => file.path);
  return (
    <>
      <DropdownMenuSeparator />
      {m.source !== "staged" && (
        <>
          <ToolItem disabled={!unstaged.length || m.busy} run={() => m.stage(true, unstaged)}>
            {t("review.stageAll")}
          </ToolItem>
          <ToolItem
            disabled={!unstaged.length || m.busy}
            run={() =>
              m.setDiscard({
                all: true,
                paths: unstaged,
                untracked: changed.some((file) => file.untracked),
              })
            }
          >
            {t("review.revertAll")}
          </ToolItem>
        </>
      )}
      {m.source !== "unstaged" && (
        <ToolItem disabled={!staged.length || m.busy} run={() => m.stage(false, staged)}>
          {t("review.unstageAll")}
        </ToolItem>
      )}
    </>
  );
}

function ReviewOptions({ m }: { m: Review }) {
  const { t } = useI18n();
  const command = useMemo(() => applyCommand(m.visible), [m.visible]);
  const paths = m.visible.map((file) => file.path);
  const changeMode = (
    key: "wrap" | "wordDiff" | "rich" | "hideImports" | "ignoreWhitespace" | "fullContext",
    label: MessageKey,
    initial: boolean
  ) => {
    const value = m.options[key] ?? initial;
    const gitOnly = key === "fullContext" || key === "ignoreWhitespace";
    return (
      <ToolItem
        key={key}
        disabled={gitOnly && !m.isRepo}
        checked={value}
        keepOpen
        run={() => m.adjust({ [key]: !value })}
      >
        {t(label)}
      </ToolItem>
    );
  };
  return (
    <ToolMenu label={t("review.options")}>
      {switches.map(([key, label, initial]) => changeMode(key, label, initial))}
      <DropdownMenuSeparator />
      <ToolItem run={() => m.adjust({ expanded: [], collapsed: paths })}>
        {t("tool.collapse")}
      </ToolItem>
      <ToolItem run={() => m.adjust({ expanded: paths, collapsed: [] })}>
        {t("tool.expand")}
      </ToolItem>
      <ToolItem run={() => m.copy(command, t("review.copyApply"))} disabled={!command}>
        {t("review.copyApply")}
      </ToolItem>
      <BulkActions m={m} />
      <DropdownMenuSeparator />
      <ToolItem run={m.refresh} disabled={m.busy}>
        {t("tool.reload")}
      </ToolItem>
    </ToolMenu>
  );
}

function ReviewMode({ m }: { m: Review }) {
  const { t } = useI18n();
  return (
    <fieldset
      aria-label={t("review.layout")}
      className="flex shrink-0 items-center gap-px rounded-lg bg-foreground/[0.04] p-0.5"
    >
      <ToolButton
        label={t("diff.modeUnified")}
        className="size-6 rounded-md aria-pressed:bg-background aria-pressed:shadow-sm"
        active={m.mode === "unified"}
        onClick={() => m.adjust({ diffMode: "unified" })}
      >
        <Rows2 />
      </ToolButton>
      <ToolButton
        label={t("diff.modeSplit")}
        className="size-6 rounded-md aria-pressed:bg-background aria-pressed:shadow-sm"
        active={m.mode === "split"}
        onClick={() => m.adjust({ diffMode: "split" })}
        data-testid="solir-diff-switch-mode"
      >
        <Columns2 />
      </ToolButton>
      <ToolButton
        label={t("review.auto")}
        title={t("review.autoHelp")}
        className="h-6 w-auto rounded-md px-1.5 text-[11px] aria-pressed:bg-background aria-pressed:shadow-sm"
        active={m.mode === "auto"}
        onClick={() => m.adjust({ diffMode: "auto" })}
      >
        {t("review.auto")}
      </ToolButton>
    </fieldset>
  );
}

function ReviewFileCount({ m }: { m: Review }) {
  const { t } = useI18n();
  return (
    <>
      {" "}
      {(!m.path || m.large) && (
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums @max-[625px]:hidden">
          {t("diff.filesCount", { count: m.files.length })}
        </span>
      )}
      {!m.large && !m.narrow && (
        <div className="shrink-0">
          <ReviewNavigation m={m} />
        </div>
      )}
    </>
  );
}
export function DiffToolbar({ m }: { m: Review }) {
  const { t } = useI18n();
  const [showPr, setShowPr] = useState<boolean>();
  const { options, adjust } = m;

  return (
    <>
      <ToolBar>
        <div className="flex min-w-0 items-center gap-1">
          {m.source !== "turn" && m.source !== "last-turn" && (
            <RootPicker root={m.options.repository} compare={m.changeRepository} />
          )}
          <ReviewSourceMenu m={m} />
          <ReviewFileCount m={m} />
          <GitControlBar m={m} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <div className="@max-[550px]:hidden">
            {!m.historical && <WorkbenchUtilityStrip tabKind="diff" />}
          </div>
          {!m.historical && m.projectId && (
            <ToolButton
              label={t("pr.cardTitle")}
              active={!!showPr}
              aria-expanded={!!showPr}
              onClick={() => setShowPr(!showPr)}
              className="@max-[390px]:hidden"
            >
              <GitPullRequest />
            </ToolButton>
          )}
          <ToolButton label={t("tool.findDiff")} active={m.find.open} onClick={() => m.find.show()}>
            <Search />
          </ToolButton>
          <ReviewMode m={m} />
          <ReviewOptions m={m} />
          <TreeButton
            open={!!options.tree}
            badge={!!options.treeFilter}
            run={() => adjust({ tree: !options.tree })}
          />
        </div>
      </ToolBar>
      <DiscardChanges m={m} />
      {!m.historical && m.projectId && showPr !== undefined && (
        <div
          key={m.projectId}
          hidden={!showPr}
          className="solir-thin-scroll max-h-[50%] shrink-0 overflow-auto border-b border-border p-2"
        >
          <PullRequestStatusCard />
        </div>
      )}
    </>
  );
}
