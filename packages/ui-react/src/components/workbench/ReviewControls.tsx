import { commitWidth } from "@solir/protocol";
import { RevisionPicker } from "./RevisionPicker";
import { ChevronDown, ChevronLeft, ChevronRight, Check } from "lucide-react";
import { REVIEW_SOURCES, type ReviewSource } from "@solir/stave";
import { useState } from "react";
import { useI18n, type MessageKey } from "../../i18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { ToolButton, ToolItem } from "../ui/ToolChrome";
import type { Review } from "./useReview";

const multipleFiles = 2;

const sources: Record<ReviewSource, MessageKey> = {
  session: "review.session",
  "last-turn": "review.lastTurn",
  turn: "review.thisTurn",
  working: "review.working",
  staged: "review.staged",
  unstaged: "review.unstaged",
  branch: "review.branch",
  commit: "repo.commits",
};

function SavedTurnSource({ m }: { m: Review }) {
  const { t } = useI18n();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("review.source")}
          title={t("review.saved")}
          className="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-medium hover:bg-accent"
        >
          {t("review.thisTurn")}
          <ChevronDown className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <ToolItem run={() => void m.dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" })}>
          {t("review.live")}
        </ToolItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function ReviewSourceMenu({ m }: { m: Review }) {
  const { t } = useI18n();
  const [visible, toggle] = useState(false);
  const [choose, setChoose] = useState<"commit" | "branch" | false>(false);

  function select(source: ReviewSource) {
    if (source === "branch" || source === "commit") return setChoose(source);
    m.changeSource(source);
  }
  let current = t(sources[m.source]);
  if (m.source === "commit") current = m.options.base?.slice(0, commitWidth.standard) || current;
  if (m.source === "turn") return <SavedTurnSource m={m} />;
  if (m.source === "branch") current = (m.status?.branch ?? "HEAD") + " → " + m.options.base;
  return (
    <DropdownMenu
      modal={false}
      open={visible}
      onOpenChange={(open) => {
        toggle(open);
        if (open) setChoose(false);
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("review.source")}
          title={current}
          className="flex h-7 max-w-[min(200px,26cqw)] shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs font-medium hover:bg-foreground/[0.06]"
        >
          <span className="truncate">{current}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="solir-thin-scroll max-h-80 min-w-48 overflow-y-auto"
      >
        {!choose &&
          REVIEW_SOURCES.filter(
            (source) => source !== "turn" && (!m.options.repository || source !== "last-turn")
          ).map((source) => (
            <ToolItem
              key={source}
              run={() => select(source)}
              checked={m.source === source}
              disabled={!m.isRepo && source !== "session"}
              keepOpen={source === "branch" || source === "commit"}
            >
              {t(sources[source])}
              {(source === "branch" || source === "commit") && (
                <ChevronRight className="ms-2 inline" />
              )}
            </ToolItem>
          ))}
        {choose && (
          <RevisionPicker
            m={m}
            close={() => toggle(false)}
            source={choose}
            back={() => setChoose(false)}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ReviewNavigation({ m }: { m: Review }) {
  const { t } = useI18n();
  if (!m.path || m.files.length < multipleFiles) return null;
  const index = m.files.findIndex((file) => file.path === m.path);
  function step(delta: number) {
    m.select(m.files[(index + delta + m.files.length) % m.files.length]?.path);
  }
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {!m.large && (
        <button
          type="button"
          className="h-6 shrink-0 cursor-pointer rounded-md bg-secondary px-2 text-xs whitespace-nowrap"
          onClick={() => m.select()}
        >
          {t("maas.filterAll")}
        </button>
      )}
      <ToolButton disabled={index <= 0} label={t("review.previousFile")} onClick={() => step(-1)}>
        <ChevronLeft />
      </ToolButton>
      <span
        className="text-[11px] text-muted-foreground tabular-nums"
        title={t("review.fileIndex", { number: index + 1, count: m.files.length })}
      >
        {index + 1}/{m.files.length}
      </span>
      <ToolButton
        disabled={index >= m.files.length - 1}
        label={t("review.nextFile")}
        onClick={() => step(1)}
      >
        <ChevronRight />
      </ToolButton>
    </div>
  );
}

function confirmation(target: NonNullable<Review["discard"]>): MessageKey {
  if (target.all) return "review.confirmAll";
  if (target.patch) return "review.confirmHunk";
  if (target.untracked) return "review.confirmDelete";
  return "review.confirmRevert";
}

export function DiscardChanges({ m }: { m: Review }) {
  const { t } = useI18n();
  const target = m.discard;
  if (!target) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-b border-border bg-secondary/50 px-3 py-2 text-xs"
      role="alert"
    >
      <div className="min-w-0 flex-1 text-balance break-words">
        {t(confirmation(target), { path: target.paths[0] ?? "", count: target.paths.length })}
        {target.all && (
          <div className="solir-thin-scroll mt-1 max-h-24 overflow-auto">
            <code>{target.paths.join(", ")}</code>
          </div>
        )}
      </div>
      <button
        type="button"
        className="cursor-pointer rounded-lg px-2 py-1.5 hover:bg-accent"
        onClick={() => m.setDiscard(null)}
      >
        {t("review.cancel")}
      </button>
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-destructive px-2 py-1.5 text-white disabled:opacity-40"
        disabled={m.busy}
        onClick={m.confirm}
      >
        <Check className="size-3" />
        {t("review.confirm")}
      </button>
    </div>
  );
}
