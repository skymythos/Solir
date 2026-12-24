import { Brain, ThumbsDown, ThumbsUp } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { supportsChatMemory, resolvedTargetEnv } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
export function MemoryMenu({ close }: { close: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const visible = useSlice(supportsChatMemory);
  if (!visible) return null;
  return (
    <button
      type="button"
      onClick={() => {
        close();
        void dispatch({ kind: "session.notes", action: "memory" });
      }}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-accent"
    >
      <Brain className="size-4" />
      {t("chatNotes.memories")}
      <span className="ms-auto ps-6 text-xs text-muted-foreground">{t("chatNotes.shortcut")}</span>
    </button>
  );
}

export function AnswerFeedback({ block }: { block: StreamBlock }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const active = useSlice((s) => s.notes?.data?.feedback.get(block.id)?.rating);
  const allowed = useSlice(
    (s) => block.sessionId === s.activeSessionId && resolvedTargetEnv(s) === "local"
  );
  if (!allowed || block.role !== "assistant" || block.kind !== "text" || !block.meta?.eventSeq)
    return null;
  const show = (rating: "up" | "down") =>
    void dispatch({ kind: "session.notes", action: "feedback", blockId: block.id, rating });
  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        title={t("chatNotes.good")}
        aria-label={t("chatNotes.good")}
        aria-pressed={active === "up"}
        className="aria-pressed:[&_svg]:fill-current"
        onClick={() => show("up")}
      >
        <ThumbsUp />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        title={t("chatNotes.bad")}
        aria-label={t("chatNotes.bad")}
        aria-pressed={active === "down"}
        className="aria-pressed:[&_svg]:fill-current"
        onClick={() => show("down")}
      >
        <ThumbsDown />
      </Button>
    </>
  );
}
