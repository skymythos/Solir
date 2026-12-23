import type { StaveState } from "@solir/stave";
import { useState, useRef, type RefObject } from "react";
import { GitBranch, GitCommitHorizontal, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "../ui/dialog";
import { GitChangesList } from "./GitChangesList";
import { useI18n } from "../../i18n";
import { useStaveGraph, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { inIndex, inWorktree, type Review } from "./useReview";
function committed(before: StaveState, after: StaveState) {
  const completed = after.gitRequest;
  if (
    after.sessionViewKey !== before.sessionViewKey ||
    !completed ||
    completed.id === before.gitRequest?.id
  )
    return false;
  if (completed.kind !== "git.commit" || completed.result !== "ok") return false;

  return true;
}

function selectionFiles(status: Review["status"], include: boolean) {
  const staged = status?.files.filter(inIndex) ?? [];
  const unstaged = status?.files.filter(inWorktree) ?? [];
  const included = new Set(staged.map((f) => f.path));
  if (include) for (const f of unstaged) included.add(f.path);
  return { unstaged, included };
}

function useCommit(m: Review, close: () => void) {
  const graph = useStaveGraph();
  const [message, edit] = useState("");
  const [selection, select] = useState({ revision: "", include: false });
  const { include, revision } = selection;
  const changed = !!revision && revision !== m.revision;
  const { status } = m;
  const branch = status?.branch ?? "";
  const { included, unstaged } = selectionFiles(status, include);
  const canCommit = m.writable && !m.busy && !changed && !!message.trim() && included.size > 0;
  function choose(next: boolean) {
    select({ revision: m.revision ?? "", include: next });
  }
  function type(value: string) {
    if (!revision) choose(false);
    edit(value);
  }
  async function commit() {
    if (!m.projectId || !canCommit) return;
    let includePaths: string[] = [];
    if (include) includePaths = unstaged.map((f) => f.path);
    const before = graph.getState();
    await m.dispatch({
      kind: "git.commit",
      projectId: m.projectId,
      message,
      includePaths,
      reviewId: m.reviewId,
    });
    if (!committed(before, graph.getState())) return;
    close();
    edit("");
    select({ revision: "", include: false });
  }
  return {
    branch,
    unstaged,
    message,
    type,
    include,
    choose,
    changed,
    count: included.size,
    canCommit,
    commit,
  };
}
interface CommitProps {
  m: Review;
  open: boolean;
  close: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}

type Action = ReturnType<typeof useCommit>;

function CommitMessage({ m, action }: { m: Review; action: Action }) {
  const { t } = useI18n();
  const { message, type, unstaged, changed, choose, commit, include } = action;
  const disabled = m.busy || !m.writable;
  return (
    <>
      <textarea
        data-testid="solir-git-commit-input"
        aria-label={t("review.commitMessage")}
        placeholder={t("review.commitMessage") + "…"}
        disabled={disabled}
        value={message}
        onChange={(event) => type(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat) return;
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          void commit();
        }}
        className="h-20 w-full resize-none bg-transparent px-3 py-2 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
      />
      <label className="relative flex cursor-pointer items-center gap-2 px-3 pt-2 pb-3 text-[13px]">
        <input
          type="checkbox"
          checked={include}
          disabled={!unstaged.length || disabled || changed}
          onChange={(event) => choose(event.target.checked)}
          className="size-3.5 accent-foreground"
        />
        {t("review.includeUnstaged")}
      </label>
    </>
  );
}

function CommitStatus({ m, action }: { m: Review; action: Action }) {
  const { t } = useI18n();
  const failure = useSlice(
    (s) => s.gitRequest?.kind === "git.commit" && s.gitRequest.result === "failed"
  );
  if (m.busy) return null;
  if (!m.writable)
    return (
      <div className="px-3 pb-2 text-xs text-muted-foreground">
        <p>{t("review.readOnly")}</p>
        <Button size="sm" variant="outline" onClick={m.refresh}>
          {t("git.refreshStatusAria")}
        </Button>
      </div>
    );
  if (action.changed)
    return (
      <div className="space-y-2 px-3 pb-2 text-xs">
        <p role="alert" className="text-muted-foreground">
          {t("review.changed")}
        </p>
        <GitChangesList files={m.status?.files ?? []} />
        <Button size="sm" variant="outline" onClick={() => action.choose(false)}>
          {t("review.reviewAgain")}
        </Button>
      </div>
    );
  if (failure)
    return (
      <p role="alert" className="px-3 pb-2 text-xs text-destructive">
        {t("review.actionFailed")}
      </p>
    );
  return null;
}

function CommitAction({ action }: { action: Action }) {
  const { t } = useI18n();
  const pending = useSlice(
    (s) => s.gitRequest?.kind === "git.commit" && s.gitRequest.result === "pending"
  );
  return (
    <div className="border-t border-border p-1">
      <button
        type="button"
        className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px] hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:opacity-50"
        disabled={!action.canCommit}
        aria-label={t("git.commit")}
        onClick={() => void action.commit()}
      >
        {pending && (
          <>
            <Loader2 className="size-4 animate-spin" />
            {t("review.committing")}
          </>
        )}
        {!pending && (
          <>
            <GitCommitHorizontal className="size-4" />
            {t("git.commit")}
          </>
        )}
        <span className="ms-auto text-xs text-muted-foreground" title={t("review.localAuthor")}>
          {t("review.localCommit", { count: action.count })}
        </span>
      </button>
    </div>
  );
}

export function CommitForm({ m, open, close, trigger }: CommitProps) {
  const { t } = useI18n();
  const action = useCommit(m, close);
  const dialog = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        ref={dialog}
        showClose={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dialog.current?.querySelector("textarea")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
        data-testid="solir-git-commit-form"
        className="solir-thin-scroll max-h-[85vh] max-w-[460px] gap-0 overflow-auto rounded-xl p-0"
      >
        <DialogTitle className="sr-only">{t("git.commit")}</DialogTitle>
        <DialogDescription
          title={action.branch}
          className="flex h-9 min-w-0 items-center gap-1.5 px-3 pt-1 text-xs text-muted-foreground"
        >
          <GitBranch className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {t("review.commitTo", { branch: action.branch })}
          </span>
        </DialogDescription>
        <CommitMessage m={m} action={action} />
        <CommitStatus m={m} action={action} />
        <CommitAction action={action} />
      </DialogContent>
    </Dialog>
  );
}
