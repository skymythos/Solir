import { useQueueTray } from "./useQueueTray";
export { useRestoreQueue } from "./useQueueTray";
import { type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CornerDownLeft,
  Paperclip,
  ListOrdered,
  MessageSquarePlus,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import type { QueuedMessageItem } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../i18n";
import { cn } from "../lib/utils";

const ICON_BTN =
  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-35";

function handleEditKey(e: KeyboardEvent, onSave: () => void, onCancel: () => void) {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
  if (e.key === "Enter") {
    e.preventDefault();
    onSave();
  }
  if (e.key === "Escape") {
    e.preventDefault();
    onCancel();
  }
}

type QueueTray = ReturnType<typeof useQueueTray>;

function IconAction(p: {
  label: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  let tone = "hover:bg-background/80 hover:text-foreground";
  if (p.danger) tone = "hover:bg-destructive/15 hover:text-destructive";
  return (
    <button
      type="button"
      disabled={p.disabled}
      onClick={p.onClick}
      aria-label={p.label}
      title={p.label}
      className={cn(ICON_BTN, tone)}
    >
      {p.children}
    </button>
  );
}

function QueueRow(p: { q: QueueTray; item: QueuedMessageItem; idx: number; t: TranslateFn }) {
  if (p.q.editingId === p.item.id) {
    return (
      <div className="flex items-center gap-1.5 rounded-xl border border-border/80 bg-background/80 px-2 py-1">
        <input
          type="text"
          value={p.q.editDraft}
          onChange={(e) => p.q.setEditDraft(e.target.value)}
          onKeyDown={(e) => handleEditKey(e, () => p.q.saveEdit(p.item), p.q.clearEdit)}
          aria-label={p.t("composer.queueEdit")}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
        />
        <button
          type="button"
          onClick={() => p.q.saveEdit(p.item)}
          disabled={!p.q.editDraft.trim()}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:brightness-95 disabled:opacity-50"
        >
          <Check className="size-3" />
          <span>{p.t("composer.queueSave")}</span>
        </button>
        <button
          type="button"
          onClick={p.q.clearEdit}
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-secondary/80 hover:text-foreground"
        >
          <X className="size-3" />
          <span>{p.t("composer.queueCancel")}</span>
        </button>
      </div>
    );
  }
  return (
    <div data-queue-item-id={p.item.id} className="flex items-center gap-1.5 py-0.5 text-[13px]">
      {p.item.uncertain && (
        <span className="text-[var(--warn)]">{p.t("composer.queueUnknown")}</span>
      )}
      {p.item.attachments.length > 0 && (
        <span title={p.item.attachmentNames?.join(", ")}>
          <Paperclip className="size-3" />
        </span>
      )}
      <span title={p.item.prompt} className="min-w-0 flex-1 truncate text-foreground/90">
        {p.item.prompt}
      </span>
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          disabled={!p.q.canDeliver(p.item)}
          onClick={() => p.q.sendNow(p.item)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-2 py-1 text-xs disabled:cursor-default disabled:opacity-40"
        >
          <CornerDownLeft className="size-3" />
          {p.q.isStreaming && p.t("composer.steer")}
          {!p.q.isStreaming && p.t("composer.queueSendNow")}
        </button>
        <IconAction
          disabled={p.item.uncertain}
          label={p.t("composer.queueEdit")}
          onClick={() => p.q.startEdit(p.item)}
        >
          <Pencil className="size-3" />
        </IconAction>
        {p.q.canOpenSide && (
          <IconAction
            label={p.t("sidechat.fromQueue")}
            disabled={p.item.uncertain}
            onClick={() => p.q.openSide(p.item)}
          >
            <MessageSquarePlus className="size-3" />
          </IconAction>
        )}
        <IconAction
          label={p.t("composer.queueMoveUp")}
          disabled={p.idx === 0}
          onClick={() => p.q.move(p.idx, -1)}
        >
          <ArrowUp className="size-3" />
        </IconAction>
        <IconAction
          label={p.t("composer.queueMoveDown")}
          disabled={p.idx === p.q.items.length - 1}
          onClick={() => p.q.move(p.idx, 1)}
        >
          <ArrowDown className="size-3" />
        </IconAction>
        <IconAction label={p.t("composer.queueRemove")} danger onClick={() => p.q.remove(p.item)}>
          <Trash2 className="size-3" />
        </IconAction>
      </div>
    </div>
  );
}

export function ComposerQueueTray() {
  const { t } = useI18n();
  const q = useQueueTray();
  if (q.items.length === 0) return null;
  return (
    <div
      data-testid="solir-composer-queue-tray"
      className="mx-0.5 -mb-4 space-y-1.5 rounded-t-2xl border border-border/80 bg-secondary/60 px-3 pt-2.5 pb-5"
    >
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <ListOrdered className="size-3.5 text-primary" />
          <span>{t("composer.queueTitle")}</span>
          {q.items.length > 0 && (
            <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {q.items.length}
            </span>
          )}
        </div>
        <span className="text-muted-foreground">
          {q.paused && t("composer.queuePaused")}
          {!q.paused && t("composer.queueAuto")}
        </span>
      </div>
      {q.items.length > 0 && (
        <div className="solir-thin-scroll max-h-[20dvh] space-y-1 overflow-y-auto">
          {q.items.map((item, idx) => (
            <QueueRow key={item.id} q={q} item={item} idx={idx} t={t} />
          ))}
        </div>
      )}
    </div>
  );
}
