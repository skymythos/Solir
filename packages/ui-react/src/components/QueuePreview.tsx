import { turnStatus } from "@solir/protocol";
import { canSteerDraft, sessionRuntime } from "@solir/stave";
import { modelChoiceLabel } from "../lib/engineLabels";
import { useState } from "react";
import { ArrowRight, ListOrdered, Paperclip, Share, Check, ChevronDown } from "lucide-react";
import type { QueuedMessageItem } from "@solir/protocol";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

type Recovery = "retry" | "dismiss" | "reconcile" | "resume";
function useRecovery(item: QueuedMessageItem) {
  const dispatch = useDispatch();
  const [busy, setBusy] = useState(false);
  const connected = useSlice((s) => s.connected);
  const running = useSlice((s) => s.isStreaming);
  const run = useSlice((s) => s.sessions.find((x) => x.id === item.sessionId)?.latestRun);
  const recover = async (action: Recovery) => {
    if (busy || !connected) return;
    setBusy(true);
    try {
      await dispatch({
        kind: "session.queueRecover",
        sessionId: item.sessionId,
        itemId: item.id,
        prompt: item.prompt,
        action,
        runId: item.runId,
      });
    } finally {
      setBusy(false);
    }
  };
  return {
    recover,
    running,
    disabled: busy || !connected,
    stopped: run?.status === turnStatus.stopped,
  };
}

export function QueueResume({ item }: { readonly item: QueuedMessageItem }) {
  const { t } = useI18n();
  const { recover, disabled, stopped } = useRecovery(item);
  let label = t("composer.queuePaused");
  if (stopped) label = t("queue.previous");
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="truncate text-muted-foreground" title={label}>
        {label}
      </span>
      <Button
        size="sm"
        className="h-6 gap-1 px-1.5"
        variant="ghost"
        disabled={disabled}
        onClick={() => void recover("resume")}
      >
        {t("queue.resume")}
        <ArrowRight />
      </Button>
    </div>
  );
}

export function QueuePreview({ item }: { readonly item: QueuedMessageItem }) {
  const { t } = useI18n();
  const { recover, disabled, running } = useRecovery(item);
  const choice = useSlice((state) => {
    const session = state.sessions.find((s) => s.id === item.sessionId);
    const cli = state.clis.find((c) => c.id === (item.toolId || session?.cli));
    return modelChoiceLabel(item, sessionRuntime(cli, session, item.model), t);
  });
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          title={item.prompt}
          className="flex min-w-0 cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 text-left text-foreground/90 hover:underline @min-[27rem]/queue:flex-1"
        >
          {item.uncertain && (
            <span className="w-full text-xs text-[var(--warn)]">{t("composer.queueUnknown")}</span>
          )}
          {item.attachments.length > 0 && <Paperclip className="size-3 shrink-0" />}
          <span className="min-w-0 flex-1 truncate">{item.prompt}</span>
          <span className="max-w-[42%] truncate text-xs text-muted-foreground" title={choice}>
            {choice}
          </span>
        </button>
      </DialogTrigger>
      <DialogContent className="solir-thin-scroll max-h-[calc(100dvh-2rem)] max-w-lg gap-3 overflow-y-auto">
        <DialogTitle>{t("queue.preview")}</DialogTitle>
        <DialogDescription className="wrap-anywhere text-xs">{choice}</DialogDescription>
        <div className="solir-thin-scroll max-h-[50dvh] min-w-0 space-y-2 overflow-auto">
          <p className="text-sm whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
            {item.prompt}
          </p>
          {item.attachments.map((ref, i) => (
            <div
              key={ref + i}
              className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-xs"
            >
              <Paperclip className="size-3.5 shrink-0" />
              <span className="truncate">
                {item.attachmentNames?.[i] || t("queue.attachment", { number: i + 1 })}
              </span>
            </div>
          ))}
        </div>
        {item.uncertain && (
          <>
            <p className="text-[13px] text-muted-foreground">{t("queue.confirm")}</p>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <Button variant="ghost" disabled={disabled} onClick={() => void recover("dismiss")}>
                {t("queue.dismiss")}
              </Button>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => void recover("reconcile")}
              >
                {t("queue.verify")}
              </Button>
              <Button disabled={running || disabled} onClick={() => void recover("retry")}>
                {t("queue.retry")}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const modes = [
  { mode: "queue", icon: ListOrdered, key: "queue.queue" },
  { mode: "steer", icon: Share, key: "queue.steer" },
] as const;

export function FollowUpMode() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const mode = useSlice((s) => s.followUpQueueMode);
  const [open, setOpen] = useState(false);
  const steer = useSlice(canSteerDraft);
  if (!steer)
    return (
      <span
        title={t("agent.queue")}
        className="flex items-center gap-1 px-1.5 text-xs text-muted-foreground"
      >
        <ListOrdered className="size-3.5" />
        {t("queue.queue")}
      </span>
    );
  const selected = modes.find((x) => x.mode === mode) ?? modes[0];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("queue.preference")}
          title={t("queue.preference")}
          className="flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-1 text-xs text-muted-foreground hover:bg-secondary"
        >
          <selected.icon className="size-3.5" />
          <span className="hidden sm:inline">{t(selected.key)}</span>
          <ChevronDown className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-56 p-1.5">
        {modes.map((x) => (
          <button
            key={x.mode}
            type="button"
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] hover:bg-secondary"
            aria-pressed={mode === x.mode}
            onClick={() => {
              void dispatch({ kind: "ui.setFollowUpQueueMode", mode: x.mode });
              setOpen(false);
            }}
          >
            <x.icon className="size-3.5" />
            {t(x.key)}
            {mode === x.mode && <Check className="ml-auto size-3.5" />}
          </button>
        ))}
        <p className="p-2 text-xs text-muted-foreground">{t("queue.alt")}</p>
      </PopoverContent>
    </Popover>
  );
}
