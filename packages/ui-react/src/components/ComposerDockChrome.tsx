import { ArrowUp, CornerDownLeft, ListOrdered, Square } from "lucide-react";
import type { FollowUpQueueMode } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch } from "../primitives/StaveContext";
import {
  AttachmentUploadButton,
  ComposerEngineControls,
  PermissionModeSelect,
} from "./ComposerControls";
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
  followUpQueueMode,
}: {
  readonly isStreaming: boolean;
  readonly canSend: boolean;
  readonly canSteer?: boolean;
  readonly followUpQueueMode: FollowUpQueueMode;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (isStreaming) {
    const isQueueDefault = followUpQueueMode === "queue";
    let followUpLabel = t("composer.steer");
    let hintText = t("composer.steerHint");
    if (isQueueDefault) {
      followUpLabel = t("composer.queueAction");
      hintText = t("composer.queueHint");
    }

    return (
      <div className="inline-flex items-center gap-1.5">
        {Boolean(canSteer) && (
          <>
            <span
              data-testid="solir-composer-followup-hint"
              className="hidden text-[10.5px] text-muted-foreground sm:inline"
            >
              {hintText}
            </span>
            <button
              type="submit"
              aria-label={followUpLabel}
              title={followUpLabel}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-border bg-secondary/90 text-foreground shadow-xs transition-[background-color,transform] duration-150 hover:bg-accent active:scale-95"
            >
              {isQueueDefault && <ListOrdered className="size-3.5" />}
              {!isQueueDefault && <CornerDownLeft className="size-3.5" />}
            </button>
          </>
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
  followUpQueueMode = "steer",
}: {
  readonly canSend: boolean;
  readonly canSteer?: boolean;
  readonly isStreaming: boolean;
  readonly followUpQueueMode?: FollowUpQueueMode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 pt-0.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
        <AttachmentUploadButton />
        <ComposerAppshotPopover />
        <ComposerDictationPopover />
        <ComposerEngineControls />
        <PermissionModeSelect />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <ContextUsageBadge />
        <ComposerActionButton
          isStreaming={isStreaming}
          canSend={canSend}
          canSteer={canSteer}
          followUpQueueMode={followUpQueueMode}
        />
      </div>
    </div>
  );
}
