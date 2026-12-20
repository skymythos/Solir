import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CornerDownLeft,
  ListOrdered,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { QueueMutationKindName, QueuedMessageItem } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";
import { useI18n, type TranslateFn } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { cn } from "../lib/utils";

const EMPTY_QUEUE: readonly QueuedMessageItem[] = Object.freeze([]);
const ICON_BTN =
  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-35";

type RemovedEntry = { readonly sessionId: string; readonly item: QueuedMessageItem };

function upsertQueue(
  dispatch: IntentDispatcher["dispatch"],
  sessionId: string,
  mutation: QueueMutationKindName,
  fields?: { itemId?: string; prompt?: string; orderedIds?: readonly string[] }
): void {
  void dispatch({ kind: "session.queueUpsert", sessionId, mutation, ...fields });
}

function buildSwappedIds(items: readonly QueuedMessageItem[], index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= items.length) return null;
  const ids = items.map((entry) => entry.id);
  const [current, swap] = [ids[index], ids[target]];
  if (!current || !swap) return null;
  [ids[index], ids[target]] = [swap, current];
  return ids;
}

function dispatchSendNow(
  dispatch: IntentDispatcher["dispatch"],
  sessionId: string,
  item: QueuedMessageItem,
  rt: { isStreaming: boolean; cli: string; model: string; effort: string }
): void {
  upsertQueue(dispatch, sessionId, "remove", { itemId: item.id });
  const idempotencyKey = `queue-now-${item.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (rt.isStreaming) {
    void dispatch({ kind: "session.steer", sessionId, prompt: item.prompt, idempotencyKey });
    return;
  }
  void dispatch({
    kind: "chat.send",
    isolated: true,
    sessionId,
    prompt: item.prompt,
    cli: rt.cli,
    model: item.model || rt.model,
    effort: item.effort || rt.effort,
    idempotencyKey,
  });
}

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

function useQueueTray() {
  const dispatch = useDispatch();
  const sessionId = useSlice((s) => s.activeSessionId);
  const items = useSlice((s) => s.queuedBySession[s.activeSessionId] ?? EMPTY_QUEUE);
  const isStreaming = useSlice((s) => s.isStreaming);
  const cli = useSlice((s) => s.selectedCli);
  const model = useSlice((s) => s.selectedModel);
  const effort = useSlice((s) => s.selectedEffort);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [lastRemoved, setLastRemoved] = useState<RemovedEntry | null>(null);

  let undoEntry: RemovedEntry | null = null;
  if (lastRemoved && lastRemoved.sessionId === sessionId) undoEntry = lastRemoved;
  const clearEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  return {
    items,
    editingId,
    editDraft,
    undoEntry,
    setEditDraft,
    clearEdit,
    startEdit: (item: QueuedMessageItem) => {
      setEditingId(item.id);
      setEditDraft(item.prompt);
    },
    sendNow: (item: QueuedMessageItem) => {
      if (editingId === item.id) clearEdit();
      dispatchSendNow(dispatch, sessionId, item, { isStreaming, cli, model, effort });
    },
    saveEdit: (item: QueuedMessageItem) => {
      const prompt = editDraft.trim();
      if (!prompt) return;
      upsertQueue(dispatch, sessionId, "update", { itemId: item.id, prompt });
      clearEdit();
    },
    move: (idx: number, delta: -1 | 1) => {
      const orderedIds = buildSwappedIds(items, idx, delta);
      if (orderedIds) upsertQueue(dispatch, sessionId, "reorder", { orderedIds });
    },
    remove: (item: QueuedMessageItem) => {
      setLastRemoved({ sessionId, item });
      if (editingId === item.id) clearEdit();
      upsertQueue(dispatch, sessionId, "remove", { itemId: item.id });
    },
    undo: () => {
      if (!undoEntry) return;
      const { sessionId: sid, item } = undoEntry;
      setLastRemoved(null);
      upsertQueue(dispatch, sid, "enqueue", { prompt: item.prompt });
    },
  };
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
    <div
      data-queue-item-id={p.item.id}
      className="flex items-center gap-1.5 rounded-xl border border-border/60 bg-secondary/45 px-2.5 py-1 text-xs"
    >
      <span className="min-w-0 flex-1 truncate text-foreground/90">{p.item.prompt}</span>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconAction label={p.t("composer.queueSendNow")} onClick={() => p.q.sendNow(p.item)}>
          <CornerDownLeft className="size-3" />
        </IconAction>
        <IconAction label={p.t("composer.queueEdit")} onClick={() => p.q.startEdit(p.item)}>
          <Pencil className="size-3" />
        </IconAction>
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
  if (q.items.length === 0 && q.undoEntry === null) return null;
  return (
    <div
      data-testid="solir-composer-queue-tray"
      className="mb-2 space-y-1.5 rounded-2xl border border-border/80 bg-card/85 px-3 py-2 shadow-xs backdrop-blur-md"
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
        {q.undoEntry !== null && (
          <button
            type="button"
            onClick={q.undo}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-secondary/80"
          >
            <RotateCcw className="size-3" />
            <span>{t("composer.queueUndo")}</span>
          </button>
        )}
      </div>
      {q.items.length > 0 && (
        <div className="space-y-1">
          {q.items.map((item, idx) => (
            <QueueRow key={item.id} q={q} item={item} idx={idx} t={t} />
          ))}
        </div>
      )}
    </div>
  );
}
