import { ArrowUp, Square } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch } from "../primitives/StaveContext";
import { AttachmentUploadButton, ComposerEngineControls } from "./ComposerControls";
import { ContextUsageBadge } from "./ContextUsageBadge";
import { cn } from "../lib/utils";

function sendButtonClass(canSend: boolean): string {
  if (canSend) {
    return "bg-primary text-primary-foreground shadow-xs hover:brightness-95 active:scale-95";
  }
  return "cursor-not-allowed bg-foreground/[0.08] text-muted-foreground";
}

function ComposerActionButton({
  isStreaming,
  canSend,
}: {
  isStreaming: boolean;
  canSend: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (isStreaming) {
    return (
      <button
        type="button"
        onClick={() => void dispatch({ kind: "chat.stop" })}
        aria-label={t("composer.stop")}
        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full bg-destructive text-white shadow-xs transition-all hover:brightness-95 active:scale-95"
      >
        <Square className="size-3 fill-current" />
      </button>
    );
  }
  return (
    <button
      type="submit"
      disabled={!canSend}
      aria-label={t("composer.send")}
      className={cn(
        "inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-all",
        sendButtonClass(canSend)
      )}
    >
      <ArrowUp className="size-3.5" />
    </button>
  );
}

export function ComposerToolbar({
  canSend,
  isStreaming,
}: {
  canSend: boolean;
  isStreaming: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-1.5 pt-0.5">
      <div className="flex min-w-0 items-center gap-0.5">
        <AttachmentUploadButton />
        <ComposerEngineControls />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <ContextUsageBadge />
        <ComposerActionButton isStreaming={isStreaming} canSend={canSend} />
      </div>
    </div>
  );
}
