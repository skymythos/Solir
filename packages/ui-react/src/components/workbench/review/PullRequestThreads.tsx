import { reviewLimits } from "@solir/stave";
import { useState } from "react";
import type { GitHubReviewThread } from "@solir/protocol";
import { Check, RotateCcw } from "lucide-react";
import { ThreadHeader, ThreadHunk } from "./PullRequestHunk";
import { Button } from "../../ui/button";
import { Comment } from "./PullRequestComment";
import { reviewLink, type ReviewProps } from "./usePullRequest";

type ThreadProps = ReviewProps & { readonly thread: GitHubReviewThread };

function ReplyEditor({ m, pr, thread }: ThreadProps) {
  const { t, view, run } = m;
  const reply = view?.reply;
  if (!reply || reply.threadId !== thread.id) return null;
  const stale = reply.revision !== pr.revision;
  const submit = () => run("reply", thread.id);
  const locked = m.locked || !thread.canReply;
  const readOnly = locked || stale;
  const disabled = readOnly || !reply.body.trim();
  return (
    <div className="space-y-2 p-2">
      {stale && (
        <div className="flex items-center justify-between gap-1 px-1 text-xs text-muted-foreground">
          {t("pr.reviewReply")}
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            onClick={() => run("edit", thread.id, reply.body)}
          >
            {t("pr.confirmDraft")}
          </Button>
        </div>
      )}
      <textarea
        aria-label={t("pr.answer")}
        placeholder={t("pr.answer")}
        readOnly={readOnly}
        value={reply.body}
        ref={focusReply}
        maxLength={reviewLimits.replyChars}
        className="block min-h-20 w-full resize-y rounded-lg border border-border bg-background p-2.5 text-[13px] outline-none focus:border-foreground/40"
        onChange={(e) => run("edit", thread.id, e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            run("cancel", thread.id);
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !disabled) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex items-center justify-end gap-1">
        <span className="mr-auto truncate pl-1 text-xs text-muted-foreground">@{pr.viewer}</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={Boolean(view.pending)}
          onClick={() => run("cancel", thread.id)}
        >
          {t("pr.cancel")}
        </Button>
        <Button size="sm" disabled={disabled} onClick={submit}>
          {t("pr.post")}
        </Button>
      </div>
    </div>
  );
}
function focusReply(node: HTMLTextAreaElement | null) {
  node?.focus();
}

function DiscussionActions({ m, pr, thread }: ThreadProps) {
  const { t, view, run } = m;
  if (view?.reply?.threadId === thread.id) return <ReplyEditor m={m} pr={pr} thread={thread} />;
  let label = t("pr.resolve");
  let action: "resolve" | "reopen" = "resolve";
  let Icon = Check;
  if (thread.resolved) {
    action = "reopen";
    label = t("pr.reopen");
    Icon = RotateCcw;
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-1.5">
      <Button
        size="sm"
        variant="ghost"
        className="text-xs"
        disabled={m.locked || !thread.canReply || !!view?.reply}
        onClick={() => run("edit", thread.id)}
      >
        {t("pr.reply")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="gap-1 text-xs"
        disabled={m.locked || !thread.canResolve}
        onClick={() => run(action, thread.id)}
      >
        <Icon className="size-3.5" />
        {label}
      </Button>
    </div>
  );
}

export function Discussion(props: ThreadProps & { reveal?: boolean; inline?: boolean }) {
  const { m, pr, thread } = props;
  const { t } = m;
  const [expanded, setExpanded] = useState(!thread.resolved);
  const open = props.reveal || expanded || m.view?.reply?.threadId === thread.id;
  return (
    <article
      className="min-w-0 divide-y divide-border/60 overflow-hidden rounded-xl border border-border/75"
      data-review-thread={thread.id}
    >
      <ThreadHeader thread={thread} m={m} open={open} toggle={() => setExpanded(!open)} />
      {open && (
        <>
          {!props.inline && <ThreadHunk thread={thread} />}
          {thread.comments.map((item) => (
            <Comment {...props} key={item.id} item={item} />
          ))}
          {thread.partial && (
            <a
              href={reviewLink(thread.comments[0]?.url ?? "")}
              target="_blank"
              rel="noreferrer"
              className="block p-2 text-xs text-muted-foreground underline"
            >
              {t("pr.partial")}
            </a>
          )}
          <DiscussionActions m={m} pr={pr} thread={thread} />
        </>
      )}
    </article>
  );
}
