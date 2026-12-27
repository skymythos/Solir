import { ArrowDownFromLine, ArrowUpFromLine, Loader2, UnfoldVertical } from "lucide-react";
import type { ReviewDirection } from "@solir/stave";
import { useI18n } from "../../i18n";
import type { ReviewGap } from "../../primitives/diffPatch";
import type { FileReviewProps } from "./DiffFileActions";
import { ToolButton } from "../ui/ToolChrome";

export function DiffGapControl({ m, file, gap }: FileReviewProps & { gap: ReviewGap }) {
  const { t } = useI18n();
  const context = m.context?.get(file.path);
  const disabled = m.busy || context?.status === "loading";
  const expand = (direction: ReviewDirection) =>
    void m.dispatch({
      kind: "review.context",
      path: file.path,
      gap: gap.index,
      direction,
    });
  const textClass =
    "min-w-0 cursor-pointer truncate py-1 hover:text-foreground disabled:pointer-events-none";
  if (gap.state === "stale")
    return (
      <button type="button" className={textClass} onClick={m.refresh}>
        {t("review.staleContext")}
      </button>
    );
  if (gap.state === "failed")
    return (
      <button
        type="button"
        disabled={disabled}
        className={textClass}
        onClick={() => expand(context?.direction ?? "all")}
      >
        {t("review.retryContext")}
      </button>
    );
  if (gap.state === "loading")
    return (
      <output className="flex items-center gap-2">
        <Loader2 className="size-3 animate-spin" />
        {t("review.loadingContext")}
      </output>
    );
  let summary = t("review.expandContext");
  if (gap.count !== undefined) summary = t("review.linesHidden", { count: gap.count });
  return (
    <div className="flex min-w-0 items-center gap-1 font-sans text-xs">
      {gap.position !== "last" && (
        <ToolButton
          disabled={disabled}
          className="size-6"
          label={t("review.moreAbove")}
          onClick={() => expand("up")}
        >
          <ArrowUpFromLine />
        </ToolButton>
      )}
      {gap.position !== "first" && (
        <ToolButton
          disabled={disabled}
          className="size-6"
          label={t("review.moreBelow")}
          onClick={() => expand("down")}
        >
          <ArrowDownFromLine />
        </ToolButton>
      )}
      <button
        type="button"
        disabled={disabled}
        className={textClass + " flex items-center gap-1"}
        title={t("review.expandContext")}
        onClick={() => expand("all")}
      >
        <UnfoldVertical className="size-3 shrink-0" />
        <span className="truncate">{summary}</span>
      </button>
    </div>
  );
}
