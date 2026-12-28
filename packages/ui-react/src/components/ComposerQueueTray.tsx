import { QueuePreview, QueueResume } from "./QueuePreview";
import { useQueueTray } from "./useQueueTray";
export { useRestoreQueue } from "./useQueueTray";
import { type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CornerDownLeft,
  ListOrdered,
  MessageSquarePlus,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import type { QueuedMessageItem } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../i18n";
import { cn } from "../lib/utils";
import { useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";

function handleEditKey(e: KeyboardEvent, onSave: () => void, onCancel: () => void) {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
  if (e.key === "Enter" && !e.shiftKey) {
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
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      disabled={p.disabled}
      onClick={p.onClick}
      aria-label={p.label}
      title={p.label}
      className={cn("size-6 [&_svg]:size-3", tone)}
    >
      {p.children}
    </Button>
  );
}

function QueueRow(p: { q: QueueTray; item: QueuedMessageItem; idx: number; t: TranslateFn }) {
  if (p.q.editingId === p.item.id) {
    return (
      <div className="flex items-center gap-1.5 rounded-xl border border-border/80 bg-background/80 px-2 py-1">
        <textarea
          rows={2}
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
    <div
      data-queue-item-id={p.item.id}
      className="flex min-w-0 flex-col gap-1 py-0.5 text-[13px] @min-[27rem]/queue:flex-row @min-[27rem]/queue:items-center @min-[27rem]/queue:gap-1.5"
    >
      <QueuePreview item={p.item} />
      {!p.item.uncertain && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-0.5">
          {p.item.workspaceMode !== "propose" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!p.q.canDeliver(p.item)}
              onClick={() => p.q.sendNow(p.item)}
              className="h-6 gap-1 rounded-full px-2 [&_svg]:size-3"
            >
              <CornerDownLeft className="size-3" />
              {p.q.isStreaming && p.t("composer.steer")}
              {!p.q.isStreaming && p.t("composer.queueSendNow")}
            </Button>
          )}
          <IconAction
            disabled={p.item.uncertain}
            label={p.t("composer.queueEdit")}
            onClick={() => p.q.startEdit(p.item)}
          >
            <Pencil className="size-3" />
          </IconAction>
          {p.q.canOpenSide && p.item.workspaceMode !== "propose" && (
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
      )}
    </div>
  );
}

export function ComposerQueueTray() {
  const items = useSlice((s) => s.queuedBySession[s.activeSessionId]);
  if (!items?.length) return null;
  return <QueuedFollowUps items={items} />;
}

function QueuedFollowUps({ items }: { readonly items: readonly QueuedMessageItem[] }) {
  const { t } = useI18n();
  const q = useQueueTray(items);
  return (
    <div
      data-testid="solir-composer-queue-tray"
      className="@container/queue mx-0.5 -mb-4 min-w-0 space-y-1.5 rounded-t-2xl border border-border/80 bg-secondary/60 px-3 pt-2.5 pb-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <ListOrdered className="size-3.5 text-primary" />
          <span>{t("composer.queueTitle")}</span>
          <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {items.length}
          </span>
        </div>
        {!q.isStreaming && q.items[0] && !q.items[0].uncertain && <QueueResume item={q.items[0]} />}
        {q.isStreaming && q.paused && (
          <span className="text-muted-foreground">{t("composer.queuePaused")}</span>
        )}
        {!q.paused && <span className="text-muted-foreground">{t("composer.queueAuto")}</span>}
      </div>
      <div className="solir-thin-scroll max-h-[20dvh] space-y-1 overflow-y-auto">
        {items.map((item, idx) => (
          <QueueRow key={item.id} q={q} item={item} idx={idx} t={t} />
        ))}
      </div>
    </div>
  );
}
