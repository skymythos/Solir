import { responseState } from "@solir/stave";
import { ChevronLeft, ChevronRight, LoaderCircle } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";

export function ResponseChoice({ block }: { block: StreamBlock }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const id = block.sessionId;
  const viewKey = useSlice((s) => s.sessionViewKey);
  const status = useSlice((s) => responseState(s, id));
  if (status === "hidden") return null;
  const picking = status === "picking";
  const blocked = status !== "ready";
  const { responseIndex: index = 0, responseCount: count = 0 } = block.meta ?? {};
  const select = (step: 1 | -1) =>
    void dispatch({ kind: "history.select", blockId: block.id, viewKey, step });
  return (
    <div
      className="inline-flex items-center gap-0.5 tabular-nums text-muted-foreground"
      title={t("responses.hint")}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={blocked || index <= 0}
        aria-label={t("responses.prev")}
        onClick={() => select(-1)}
      >
        <ChevronLeft />
      </Button>
      <output className="flex min-w-7 justify-center text-xs">
        {picking && <LoaderCircle className="size-3.5 animate-spin" />}
        {!picking && (
          <>
            {index + 1}/{count}
          </>
        )}
      </output>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={blocked || index >= count - 1}
        aria-label={t("responses.next")}
        onClick={() => select(1)}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}
