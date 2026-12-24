import { ArrowUp, Plus, Square } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "./ui/popover";
import { GoalMenuItem } from "./ConversationGoal";
import { FollowUpMode } from "./QueuePreview";
import { ModeSelect } from "./ThreadControls";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { AttachmentUploadButton, ComposerEngineControls } from "./ComposerControls";
import { ComposerAppshotPopover } from "./ComposerAppshotPopover";
import { ComposerDictationPopover } from "./ComposerDictationPopover";
import { cn } from "../lib/utils";

function sendButtonClass(canSend: boolean): string {
  if (canSend) {
    return "bg-foreground text-background hover:brightness-95 active:scale-95";
  }
  return "cursor-default bg-foreground/[0.1] text-foreground/40";
}

function ComposerActionButton({
  isStreaming,
  onSteer,
  canSend,
}: {
  readonly isStreaming: boolean;
  readonly canSend: boolean;
  readonly onSteer: () => void;
}) {
  const { t } = useI18n();
  if (isStreaming && !canSend) return null;
  return (
    <button
      type="submit"
      onClick={(event) => {
        if (!isStreaming || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        onSteer();
      }}
      disabled={!canSend}
      aria-label={t("composer.send")}
      title={t("composer.send")}
      className={cn(
        "inline-flex size-8 cursor-pointer items-center justify-center rounded-full transition-[background-color,filter,transform] duration-150",
        sendButtonClass(canSend)
      )}
    >
      <ArrowUp className="size-[17px]" />
    </button>
  );
}

function ComposerExtras() {
  const { t } = useI18n();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("composer.attachTooltip")}
          title={t("composer.attachTooltip")}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/[0.06]"
        >
          <Plus className="size-[18px]" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-auto min-w-44 p-1">
        <AttachmentUploadButton />
        <GoalMenuItem />
        <ComposerAppshotPopover />
      </PopoverContent>
    </Popover>
  );
}

export function ComposerToolbar({
  onSteer,
  canSend,
  isStreaming,
}: {
  readonly canSend: boolean;
  readonly onSteer: () => void;
  readonly isStreaming: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
      <div className="flex shrink-0 items-center gap-0.5">
        <ComposerExtras />
        <ModeSelect />
      </div>
      <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-0.5">
        <ComposerEngineControls />
        <ComposerDictationPopover />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {isStreaming && canSend && <FollowUpMode />}
        {isStreaming && <StopButton />}
        <ComposerActionButton onSteer={onSteer} isStreaming={isStreaming} canSend={canSend} />
      </div>
    </div>
  );
}

export function StopButton() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const status = useSlice((s) => s.stopBySession[s.activeSessionId]);
  const interrupted = useSlice(
    (s) => s.sessions.find((item) => item.id === s.activeSessionId)?.latestRun?.status === "unknown"
  );
  const labeled = Boolean(status || interrupted);
  let text = t("composer.stop");
  if (status === "stopping") text = t("thread.stopping");
  if (status === "recheck") text = t("thread.recheck");
  if (interrupted) text = t("thread.resolveRun");
  return (
    <button
      type="button"
      onClick={() => void dispatch({ kind: "chat.stop" })}
      aria-label={text}
      title={text}
      disabled={status === "stopping"}
      className={cn(
        "inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-foreground text-background shadow-xs hover:brightness-95 disabled:cursor-progress disabled:opacity-60",
        labeled && "px-2.5 text-xs",
        !labeled && "w-8"
      )}
    >
      {!labeled && <Square className="size-3 fill-current" />}
      {labeled && text}
    </button>
  );
}
