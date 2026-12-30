import { useMemo } from "react";
import { Check, CheckCheck, ChevronRight, Minus, Plus, RotateCcw } from "lucide-react";
import type { DiffFileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { applyCommand } from "../../primitives/diffReview";
import { cn } from "../../lib/utils";
import { FilePathLabel } from "../ui/FilePathLabel";
import { ToolButton, ToolItem, ToolMenu, toggleEntry } from "../ui/ToolChrome";
import { inIndex, inWorktree, type Review } from "./useReview";

export interface FileReviewProps {
  m: Review;
  file: DiffFileSummary;
}
function changeStatus({ m, file }: FileReviewProps) {
  if (!m.writable || m.source === "branch") return;
  return m.status?.files.find((item) => item.path === file.path && !item.conflicted);
}

function FileChanges({ m, file }: FileReviewProps) {
  const { t } = useI18n();
  const { path } = file;
  const status = changeStatus({ m, file });
  if (!status) return null;
  const canStage = m.source !== "staged" && inWorktree(status);
  let revert = t("review.revert");
  if (status.untracked) revert = t("review.delete");
  return (
    <>
      {canStage && (
        <ToolItem
          testId={"solir-git-stage-" + path}
          icon={<Plus />}
          disabled={m.busy}
          run={() => m.stage(true, [path])}
        >
          {t("review.stage")}
        </ToolItem>
      )}
      {m.source !== "unstaged" && inIndex(status) && (
        <ToolItem icon={<Minus />} disabled={m.busy} run={() => m.stage(false, [path])}>
          {t("review.unstage")}
        </ToolItem>
      )}
      {canStage && (
        <ToolItem
          icon={<RotateCcw />}
          disabled={m.busy}
          run={() => m.setDiscard({ paths: [path], untracked: status.untracked })}
        >
          {revert}
        </ToolItem>
      )}
    </>
  );
}

function Actions({ m, file }: FileReviewProps) {
  const { t } = useI18n();
  const command = useMemo(() => applyCommand([file]), [file]);
  return (
    <ToolMenu label={t("review.moreFile")}>
      {!m.snapshot && <ToolItem run={() => m.open(file.path)}>{t("review.openFile")}</ToolItem>}
      {m.snapshot && (
        <>
          <ToolItem
            disabled={file.patch.includes("--- /dev/null")}
            run={() => m.open(file.path, undefined, true)}
          >
            {(m.source === "commit" && t("repo.before")) || t("review.turnBefore")}
          </ToolItem>
          <ToolItem
            disabled={file.patch.includes("+++ /dev/null")}
            run={() => m.open(file.path, undefined, false)}
          >
            {(m.source === "commit" && t("repo.after")) || t("review.turnAfter")}
          </ToolItem>
        </>
      )}
      <ToolItem run={() => m.select(file.path)}>
        {t("review.changesIn", { path: file.path })}
      </ToolItem>
      <ToolItem run={() => m.copy(file.path, t("viewer.relative"))}>
        {t("viewer.relative")}
      </ToolItem>
      <ToolItem disabled={!command} run={() => m.copy(command, t("review.copyApply"))}>
        {t("review.copyApply")}
      </ToolItem>
      <FileChanges m={m} file={file} />
    </ToolMenu>
  );
}

function Viewed({ m, file }: FileReviewProps) {
  const { t } = useI18n();
  const { viewed } = m.options;
  const checked = viewed?.includes(file.path) ?? false;
  let label = t("review.viewed");
  if (checked) label = t("review.unview");
  return (
    <ToolButton
      label={label}
      active={checked}
      onClick={() => m.adjust({ viewed: toggleEntry(viewed, file.path) })}
      className="size-6"
    >
      {checked && <CheckCheck />}
      {!checked && <Check />}
    </ToolButton>
  );
}

export function FileHeading({
  m,
  file,
  collapsed,
  toggle,
}: FileReviewProps & { collapsed: boolean; toggle: () => void }) {
  const { t } = useI18n();
  return (
    <div className="sticky top-0 z-10 flex h-10 items-center gap-1.5 border-b border-border bg-background px-1.5 text-xs">
      <ToolButton
        label={t("diff.toggleFile", { path: file.path })}
        aria-expanded={!collapsed}
        onClick={toggle}
        className="size-6"
      >
        <ChevronRight className={cn("transition-transform", !collapsed && "rotate-90")} />
      </ToolButton>
      <button
        type="button"
        disabled={!m.projectId}
        title={file.path}
        aria-label={file.path}
        className="flex min-w-0 cursor-pointer rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => m.open(file.path)}
      >
        <FilePathLabel path={file.path} />
      </button>
      <span className="ms-auto flex shrink-0 items-center gap-1.5 px-1 font-mono text-[11px] tabular-nums">
        <span className="text-[var(--ok)]">+{file.added}</span>
        <span className="text-destructive">−{file.deleted}</span>
      </span>
      <Viewed m={m} file={file} />
      <Actions m={m} file={file} />
    </div>
  );
}

export function canChangeHunks(m: Review) {
  return (
    m.writable &&
    (m.source === "staged" || m.source === "unstaged") &&
    !m.options.ignoreWhitespace &&
    !m.options.fullContext &&
    !m.options.hideImports
  );
}

export function HunkActions({ m, file, patch }: FileReviewProps & { patch: string }) {
  const { t } = useI18n();
  const { path } = file;
  if (m.source === "staged")
    return (
      <ToolButton
        label={t("review.unstageHunk")}
        className="size-6"
        disabled={m.busy}
        onClick={() => m.hunk(path, patch, "unstage")}
      >
        <Minus />
      </ToolButton>
    );
  return (
    <span className="flex shrink-0 gap-0.5">
      <ToolButton
        label={t("review.stageHunk")}
        className="size-6"
        disabled={m.busy}
        onClick={() => m.hunk(path, patch, "stage")}
      >
        <Plus />
      </ToolButton>
      <ToolButton
        label={t("review.revertHunk")}
        className="size-6"
        disabled={m.busy}
        onClick={() => m.setDiscard({ paths: [path], untracked: false, patch })}
      >
        <RotateCcw />
      </ToolButton>
    </span>
  );
}
