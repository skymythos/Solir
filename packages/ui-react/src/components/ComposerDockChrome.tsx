import { turnStatus } from "@solir/protocol";
import { useState } from "react";
import { IdeMenu } from "./IdeContext";
import { MemoryMenu } from "./NoteActions";
import { ImageMenuEntry } from "./GeneratedImageCard";
import { Baseline, ArrowUp, Plus, Square } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "./ui/popover";
import { GoalMenuItem } from "./ConversationGoal";
import { FollowUpMode } from "./QueuePreview";
import { ModeSelect } from "./ThreadControls";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { AttachmentUploadButton } from "./ComposerAttachmentControls";
import { canReceiveFollowUp, isSessionCliLocked, sessionRuntime } from "@solir/stave";
import { modelChoiceLabel } from "../lib/engineLabels";
import { ModelPicker } from "./ui/ModelPicker";
import { ComposerAppshotPopover } from "./ComposerAppshotPopover";
import { ComposerDictationPopover } from "./ComposerDictationPopover";
import { cn } from "../lib/utils";

export function RetryModel({
  retry,
  disabled,
  obsolete,
}: {
  readonly retry: boolean;
  readonly disabled: boolean;
  readonly obsolete: boolean;
}) {
  const { t } = useI18n();
  const session = useSlice((s) => s.sessions.find((row) => row.id === s.activeSessionId));
  const cli = useSlice((s) => s.selectedCli);
  if (!retry || disabled || obsolete || !session?.cli) return null;
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-xs">
      <span className="truncate text-muted-foreground">{session.cli}</span>
      {session.cli === cli && <ComposerEngineControls />}
      {session.cli !== cli && (
        <span className="truncate">{modelChoiceLabel(session, undefined, t)}</span>
      )}
    </div>
  );
}

function ComposerEngineControls() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const session = useSlice((s) => s.sessions.find((item) => item.id === s.activeSessionId));
  const cli = useSlice((s) => s.clis.find((entry) => entry.id === s.selectedCli));
  const selected = useSlice((s) => s.selectedModel);
  const effort = useSlice((s) => s.selectedEffort);
  const locked = useSlice(isSessionCliLocked);
  const runtime = sessionRuntime(cli, session, selected);
  if (!runtime) return null;
  const run = session?.latestRun;
  let runningModel;
  if (run && canReceiveFollowUp(run.status)) runningModel = modelChoiceLabel(run, runtime, t);
  return (
    <ModelPicker
      key={viewKey}
      runtime={runtime}
      model={selected}
      effort={effort}
      disabled={locked}
      runningModel={runningModel}
      onChange={(model, nextEffort) => {
        if (model !== selected) {
          void dispatch({ kind: "nav.setModel", model });
          return;
        }
        void dispatch({ kind: "nav.setEffort", effort: nextEffort });
      }}
    />
  );
}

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
  const [open, show] = useState(false);
  const { t } = useI18n();
  return (
    <Popover open={open} onOpenChange={show}>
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
        <ImageMenuEntry close={() => show(false)} />
        <IdeMenu close={() => show(false)} />
        <MemoryMenu close={() => show(false)} />
        <GoalMenuItem />
        <ComposerAppshotPopover />
      </PopoverContent>
    </Popover>
  );
}

export function ComposerToolbar({
  onFormat,
  formatting,
  onSteer,
  canSend,
  isStreaming,
}: {
  readonly canSend: boolean;
  readonly onSteer: () => void;
  readonly isStreaming: boolean;
  readonly onFormat: () => void;
  readonly formatting: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="@container/composer">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 gap-y-1 @min-[28rem]/composer:grid-cols-[auto_minmax(0,1fr)_auto]">
        <div className="col-span-2 flex min-w-0 items-center gap-0.5 @min-[28rem]/composer:col-span-1">
          <ComposerExtras />
          <button
            type="button"
            aria-label={t("format.toolbar")}
            title={t("format.toolbar")}
            aria-pressed={formatting}
            onClick={onFormat}
            className="grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground"
          >
            <Baseline className="size-4" />
          </button>
          <ModeSelect />
        </div>
        <div className="flex min-w-0 items-center gap-0.5 @min-[28rem]/composer:justify-end">
          <ComposerEngineControls />
          <ComposerDictationPopover />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isStreaming && canSend && <FollowUpMode />}
          {isStreaming && <StopButton />}
          <ComposerActionButton onSteer={onSteer} isStreaming={isStreaming} canSend={canSend} />
        </div>
      </div>
    </div>
  );
}

export function StopButton() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const status = useSlice((s) => s.stopBySession[s.activeSessionId]);
  const interrupted = useSlice(
    (s) =>
      s.sessions.find((item) => item.id === s.activeSessionId)?.latestRun?.status ===
      turnStatus.unknown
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
