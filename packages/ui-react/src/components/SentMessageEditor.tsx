import { type KeyboardEvent } from "react";
import { SentAttachments } from "./ComposerAttachmentControls";
import { ArrowUp, Info, LoaderCircle } from "lucide-react";
import type { StaveState } from "@solir/stave";
import type { StreamBlock } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { CopyButton } from "./CopyButton";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const doubleClickCount = 2;

type Edit = StaveState["historyActions"][string];

export function useRevisionStatus(action: Edit) {
  const session = useSlice((s) => s.sessions.find((item) => item.id === action.sessionId));
  const running = useSlice((s) => s.streamingBySession[action.sessionId]);
  const queued = useSlice((s) => s.queuedBySession[action.sessionId]?.length);
  const uncertain = useSlice((s) => s.pendingReceipts[action.sessionId] === action.id);
  const changed = action.error === "changed" || action.revision !== session?.revision;
  const busy = Boolean(running || queued);
  return {
    busy,
    changed,
    uncertain,
    disabled: busy || !!action.pending || uncertain || !action.text.trim(),
  };
}

function EditNotice({ action }: { readonly action: Edit }) {
  const { t } = useI18n();
  const { changed, busy, uncertain } = useRevisionStatus(action);
  if (uncertain) return <span role="alert">{t("history.uncertain")}</span>;
  if (action.pending) return <output>{t("history.pending")}</output>;
  if (busy) return <output>{t("history.busy")}</output>;
  if (changed) return <span role="alert">{t("history.changed")}</span>;
  if (action.error === "failed") return <span role="alert">{t("history.editFailed")}</span>;
  return <span>{t("history.consequence")}</span>;
}

export function CheckHistoryReceipt({ item }: { readonly item: Edit }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  return (
    <Button
      type="button"
      size="sm"
      className="rounded-full"
      disabled={item.pending}
      onClick={() => void dispatch({ kind: "history.action", action: "reload", id: item.id })}
    >
      {item.pending && <LoaderCircle className="motion-safe:animate-spin" />}
      {t("history.checkDelivery")}
    </Button>
  );
}

function EditorSend({ item }: { readonly item: Edit }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { changed, disabled, uncertain } = useRevisionStatus(item);
  if (uncertain) return <CheckHistoryReceipt item={item} />;
  let label = t("history.send");
  if (item.reviewedNewer) label = t("history.newerSend");
  if (changed) label = t("history.newer");
  const submit = () => {
    if (changed) {
      void dispatch({ kind: "history.action", action: "acceptNewer", id: item.id });
      return;
    }
    void dispatch({ kind: "history.action", action: "send", id: item.id });
  };
  return (
    <Button
      size="sm"
      className="max-w-full rounded-full"
      type="button"
      disabled={disabled}
      onClick={(event) => {
        if (event.detail < doubleClickCount) submit();
      }}
    >
      {item.pending && <LoaderCircle className="motion-safe:animate-spin" />}
      {!item.pending && !changed && <ArrowUp />}
      {label}
    </Button>
  );
}

function focusEditor(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.setSelectionRange(el.value.length, el.value.length);
}
export function SentMessageEditor({
  item,
  block,
}: {
  readonly item: Edit;
  readonly block: StreamBlock;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { disabled, changed, uncertain } = useRevisionStatus(item);
  const send = (action: "cancel" | "send" | "followUp") =>
    void dispatch({ kind: "history.action", id: item.id, action });
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      send("cancel");
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!changed && !disabled && !e.repeat) send("send");
  };
  return (
    <div
      data-testid="solir-sent-editor"
      className="ml-auto w-full max-w-2xl rounded-[20px] border border-border bg-card p-3 shadow-sm focus-within:border-foreground/25"
    >
      <SentAttachments meta={block.meta} sessionId={block.sessionId} />
      <textarea
        key={item.id}
        ref={focusEditor}
        className="block max-h-72 min-h-14 w-full resize-none field-sizing-content bg-transparent px-1 text-[15px] leading-relaxed outline-none"
        aria-label={t("stream.editMessage")}
        value={item.text}
        disabled={item.pending || uncertain}
        onKeyDown={keyDown}
        onChange={(e) =>
          void dispatch({
            kind: "history.action",
            action: "change",
            id: item.id,
            text: e.target.value,
          })
        }
      />
      <div className="flex items-start gap-1.5 px-1 py-2 text-xs leading-5 text-muted-foreground">
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" className="mt-0.5" aria-label={t("history.fileInfo")}>
              <Info size={14} />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-60">{t("history.filesStay")}</TooltipContent>
        </Tooltip>
        <div>
          <EditNotice action={item} />
          <p>{t("history.filesStay")}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        <CopyButton content={item.text} label={t("history.copyEdit")} />
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="mr-auto rounded-full text-muted-foreground"
          disabled={item.pending || !item.text.trim()}
          onClick={() => send("followUp")}
        >
          {t("history.followUp")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          type="button"
          className="rounded-full"
          disabled={item.pending}
          onClick={() => send("cancel")}
        >
          {t("history.cancel")}
        </Button>
        <EditorSend item={item} />
      </div>
    </div>
  );
}
