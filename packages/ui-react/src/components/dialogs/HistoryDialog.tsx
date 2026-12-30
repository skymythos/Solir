import { ChevronRight, Folder, GitBranch, LoaderCircle } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useRevisionStatus, type RevisionStatus } from "../../primitives/useRevisionStatus";
import { useI18n } from "../../i18n";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogContent,
  DialogHeader,
  DialogFooter,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { ModelPicker } from "../ui/ModelPicker";
import { CopyButton } from "../ui/CopyButton";
import { messageExcerpt } from "../../lib/quoteFormatting";
import { CheckHistoryReceipt } from "../SentMessageEditor";

const searchExcerptLength = 180;

type Action = StaveState["historyActions"][string];

export function HistoryDialog() {
  const dispatch = useDispatch();
  const item = useSlice((s) => {
    const action = s.historyActions[s.activeSessionId];
    if (s.embeddedProjectThread && action?.mode === "fork") return;
    return action;
  });
  const missing = useSlice(
    (s) =>
      !!item &&
      !s.blocksById[item.blockId] &&
      !!s.historyBySession[item.sessionId] &&
      !s.loadingSessionIds[item.sessionId]
  );
  if (!item || (item.mode === "edit" && !missing)) return null;
  const cancel = () => void dispatch({ kind: "history.action", action: "cancel", id: item.id });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !item.pending) cancel();
      }}
    >
      <DialogContent showClose={!item.pending} className="max-w-[420px] gap-4 p-5">
        {item.mode === "fork" && <BranchOptions item={item} />}
        {item.mode !== "fork" && <RetryOptions item={item} missing={missing} cancel={cancel} />}
      </DialogContent>
    </Dialog>
  );
}

function BranchOptions({ item }: { readonly item: Action }) {
  const { t } = useI18n();
  const session = useSlice((s) => s.sessions.find((x) => x.id === item.sessionId));
  const stale = session?.epoch !== item.epoch;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("history.forkFrom")}</DialogTitle>
        <DialogDescription>{t("history.choose")}</DialogDescription>
      </DialogHeader>
      {item.text && (
        <div className="rounded-xl bg-secondary px-3 py-2.5">
          <p className="line-clamp-2 text-[13px] leading-5 [overflow-wrap:anywhere]">
            {messageExcerpt(item.text, searchExcerptLength)}
          </p>
        </div>
      )}
      <BranchLocations item={item} session={session} disabled={Boolean(item.pending || stale)} />
      {item.pending && (
        <output className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle size={14} className="motion-safe:animate-spin" />
          {t("history.branching")}
        </output>
      )}
      {item.error && (
        <p role="alert" className="text-xs">
          {t("history.forkFailed")}
        </p>
      )}
      {stale && (
        <p role="alert" className="text-xs">
          {t("history.changed")}
        </p>
      )}
    </>
  );
}

function BranchLocations({
  item,
  session,
  disabled,
}: {
  readonly item: Action;
  readonly session?: StaveState["sessions"][number];
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  let title = t("history.same");
  let mode: "current" | "same_worktree" = "current";
  if (session?.worktreePath || session?.worktreeMode === "linked") {
    title = t("history.sameCopy");
    mode = "same_worktree";
  }
  const branch = (worktreeMode: "current" | "same_worktree" | "new_worktree") =>
    void dispatch({
      kind: "session.forkAtTurn",
      worktreeMode,
      sessionId: item.sessionId,
      upToSeq: item.eventSeq,
    });
  const same = () => branch(mode);
  if (!session?.projectId)
    return (
      <Button type="button" className="rounded-full" onClick={same} disabled={disabled}>
        {t("history.standalone")}
      </Button>
    );
  return (
    <div className="-mx-2 space-y-1">
      <Choice label={title} detail={t("history.sameHelp")} choose={same} disabled={disabled} />
      <Choice
        independent
        label={t("history.independent")}
        detail={t("history.independentHelp")}
        choose={() => branch("new_worktree")}
        disabled={disabled}
      />
    </div>
  );
}
function Choice(p: {
  readonly independent?: boolean;
  readonly label: string;
  readonly detail: string;
  readonly choose: () => void;
  readonly disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={p.choose}
      disabled={p.disabled}
      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
    >
      {p.independent && <GitBranch className="size-4 shrink-0" />}
      {!p.independent && <Folder className="size-4 shrink-0" />}
      <span className="flex-1">
        <span className="block text-sm font-medium">{p.label}</span>
        <span className="mt-0.5 block text-xs leading-[1.55] text-muted-foreground">
          {p.detail}
        </span>
      </span>
      <ChevronRight className="size-4 text-muted-foreground" />
    </button>
  );
}

function useRetryHint(item: Action, missing: boolean, status: RevisionStatus) {
  const { t } = useI18n();
  const { busy, changed, uncertain, unavailable } = status;
  let hint = t("history.retryDetail");
  if (item.mode === "edit") hint = t("history.consequence");
  if (busy) hint = t("history.busy");
  if (item.error === "failed") hint = t("history.editFailed");
  if (unavailable) hint = t("composer.modelUnavailable");
  if (changed) hint = t("history.changed");
  if (uncertain) hint = t("history.uncertain");
  if (missing) hint = t("history.stale");
  return hint;
}

function RetryModel(p: {
  readonly item: Action;
  readonly status: RevisionStatus;
  readonly obsolete: boolean;
}) {
  const dispatch = useDispatch();
  const { item, status } = p;
  if (p.obsolete || item.mode !== "retry") return null;
  const { editableRuntime, selection, modelLocked, label } = status;
  const onChange = (model: string, effort: string) =>
    void dispatch({ kind: "history.action", action: "model", id: item.id, model, effort });
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-xs">
      <span className="truncate text-muted-foreground">{item.toolId}</span>
      {editableRuntime && (
        <ModelPicker
          key={item.id}
          runtime={editableRuntime}
          {...selection}
          disabled={modelLocked}
          onChange={onChange}
        />
      )}
      {!editableRuntime && <span className="wrap-anywhere">{label}</span>}
    </div>
  );
}

function RetryOptions({
  item,
  missing,
  cancel,
}: {
  readonly item: Action;
  readonly missing: boolean;
  readonly cancel: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const status = useRevisionStatus(item);
  const { disabled, changed, uncertain } = status;
  const hint = useRetryHint(item, missing, status);
  const obsolete = missing || changed;
  let command: "send" | "followUp" = "send";
  let label = t("history.rerun");
  let locked = disabled;
  if (obsolete) {
    command = "followUp";
    label = t("history.followUp");
    locked = Boolean(item.pending);
  }
  const confirm = () => void dispatch({ kind: "history.action", action: command, id: item.id });
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {item.mode === "retry" && t("history.retryTitle")}
          {item.mode === "edit" && t("stream.editMessage")}
        </DialogTitle>
        <DialogDescription>{hint}</DialogDescription>
      </DialogHeader>
      <div className="flex items-start justify-between gap-1 rounded-xl bg-secondary px-3 py-2">
        <p className="max-h-40 overflow-y-auto py-1 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {item.text}
        </p>
        <CopyButton content={item.text} />
      </div>
      <RetryModel item={item} status={status} obsolete={obsolete} />
      <DialogFooter>
        <Button variant="ghost" type="button" onClick={cancel} disabled={item.pending}>
          {t("history.cancel")}
        </Button>
        {uncertain && <CheckHistoryReceipt item={item} />}
        {!uncertain && (
          <Button type="button" disabled={locked} onClick={confirm}>
            {item.pending && <LoaderCircle className="motion-safe:animate-spin" />}
            {label}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
