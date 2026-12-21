import { useCallback, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CornerDownLeft,
  Paperclip,
  ListOrdered,
  Pencil,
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
  const run = useSlice((s) => s.sessions.find((item) => item.id === sessionId)?.latestRun);
  const connected = useSlice((s) => s.connected);
  let expectedRunId: string | undefined;
  if (isStreaming && run && ["accepted", "running", "waiting_approval"].includes(run.status))
    expectedRunId = run.runId;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const clearEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  return {
    items,
    editingId,
    editDraft,
    isStreaming,
    expectedRunId,
    paused: !expectedRunId || items[0]?.runId !== expectedRunId || items[0]?.uncertain,
    canDeliver: (item: QueuedMessageItem) =>
      connected &&
      !item.uncertain &&
      (!isStreaming ||
        (Boolean(expectedRunId) && item.runId === expectedRunId && !item.attachments.length)),
    setEditDraft,
    clearEdit,
    startEdit: (item: QueuedMessageItem) => {
      setEditingId(item.id);
      setEditDraft(item.prompt);
    },
    sendNow: (item: QueuedMessageItem) => {
      if (editingId === item.id) clearEdit();
      if (isStreaming && !expectedRunId) return;
      void dispatch({
        kind: "session.steer",
        sessionId,
        queueItemId: item.id,
        expectedRunId,
        prompt: item.prompt,
        idempotencyKey: crypto.randomUUID(),
      });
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
      if (editingId === item.id) clearEdit();
      upsertQueue(dispatch, sessionId, "remove", { itemId: item.id });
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
    <div data-queue-item-id={p.item.id} className="flex items-center gap-1.5 py-0.5 text-[13px]">
      {p.item.uncertain && (
        <span className="text-[var(--warn)]">{p.t("composer.queueUnknown")}</span>
      )}
      {p.item.attachments.length > 0 && <Paperclip className="size-3" />}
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

export function useRestoreQueue() {
  const dispatch = useDispatch();
  const sessionId = useSlice((s) => s.activeSessionId);
  const connected = useSlice((s) => s.connected);
  return useCallback(
    (element: HTMLDivElement | null) => {
      if (element && connected && sessionId)
        void dispatch({ kind: "session.queueList", sessionId });
    },
    [dispatch, connected, sessionId]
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
