import type { BlockStructuralDescriptor, StreamBlock } from "@solir/protocol";
import { responseState } from "@solir/stave";
import { RotateCw } from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { InlineTextWithThreads } from "./ThreadShortcutButton";

export function retryableFailure(
  b: Pick<BlockStructuralDescriptor, "turnId" | "id" | "kind" | "role">
) {
  if (!b.turnId || b.role === "user") return false;
  return b.kind === "text" || (b.kind === "notice" && b.id.startsWith("blk-err-"));
}

export function FailedMessage({
  block,
  t,
}: {
  readonly block: StreamBlock;
  readonly t: TranslateFn;
}) {
  const dispatch = useDispatch();
  const state = useSlice((s) => responseState(s, block.sessionId));
  const allow = state !== "hidden" && retryableFailure({ ...block, turnId: block.meta?.turnId });
  return (
    <section className="min-w-0 rounded-xl border border-destructive/25 bg-destructive/[0.04] px-3.5 py-2.5 text-xs">
      <header className="flex items-center justify-between gap-2">
        <span className="font-medium text-destructive">{t("stream.errorTitle")}</span>
        {allow && (
          <button
            type="button"
            disabled={state !== "ready"}
            title={t("toolCard.retryHint")}
            className="inline-flex items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-foreground hover:bg-accent disabled:opacity-50"
            onClick={() =>
              void dispatch({ kind: "history.action", action: "retry", blockId: block.id })
            }
          >
            <RotateCw className="size-3" />
            {t("toolCard.retry")}
          </button>
        )}
      </header>
      <p className="solir-thin-scroll mt-1 max-h-56 overflow-auto leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
        <InlineTextWithThreads text={block.content} />
      </p>
    </section>
  );
}

export function RunOutcome({ status }: { readonly status: "stopped" | "failed" }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const available = useSlice((s) => responseState(s, s.activeSessionId));
  return (
    <output className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      {status === "stopped" && t("projectTabs.statusStopped")}
      {status === "failed" && t("projectTabs.statusFailed")}
      {available !== "hidden" && (
        <button
          type="button"
          disabled={available !== "ready"}
          className="rounded-full border px-2 py-1 hover:bg-accent disabled:opacity-50"
          onClick={() => void dispatch({ kind: "history.action", action: "retry" })}
        >
          {t("history.rerun")}
        </button>
      )}
    </output>
  );
}
