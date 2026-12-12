import { ArrowUp, CornerDownLeft, Square } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch } from "../primitives/StaveContext";
import { AttachmentUploadButton, ComposerEngineControls } from "./ComposerControls";
import { ComposerAppshotPopover } from "./ComposerAppshotPopover";
import { ComposerDictationPopover } from "./ComposerDictationPopover";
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
  canSteer,
}: {
  isStreaming: boolean;
  canSend: boolean;
  canSteer?: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (isStreaming) {
    return (
      <div className="inline-flex items-center gap-1">
        {Boolean(canSteer) && (
          <button
            type="submit"
            aria-label={t("composer.steer")}
            title={t("composer.steer")}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-border bg-secondary/90 text-foreground shadow-xs transition-[background-color,transform] duration-150 hover:bg-accent active:scale-95"
          >
            <CornerDownLeft className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => void dispatch({ kind: "chat.stop" })}
          aria-label={t("composer.stop")}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full bg-destructive text-white shadow-xs transition-[filter,transform] duration-150 hover:brightness-95 active:scale-95"
        >
          <Square className="size-3 fill-current" />
        </button>
      </div>
    );
  }
  return (
    <button
      type="submit"
      disabled={!canSend}
      aria-label={t("composer.send")}
      className={cn(
        "inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-[background-color,filter,transform] duration-150",
        sendButtonClass(canSend)
      )}
    >
      <ArrowUp className="size-3.5" />
    </button>
  );
}

export function ComposerToolbar({
  canSend,
  canSteer,
  isStreaming,
}: {
  canSend: boolean;
  canSteer?: boolean;
  isStreaming: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-1.5 pt-0.5">
      <div className="flex min-w-0 items-center gap-0.5">
        <AttachmentUploadButton />
        <ComposerAppshotPopover />
        <ComposerDictationPopover />
        <ComposerEngineControls />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <ContextUsageBadge />
        <ComposerActionButton isStreaming={isStreaming} canSend={canSend} canSteer={canSteer} />
      </div>
    </div>
  );
}
