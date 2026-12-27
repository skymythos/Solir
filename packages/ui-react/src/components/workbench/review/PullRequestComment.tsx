import { referenceLimits } from "@solir/stave";
import { reviewTime } from "./reviewLabels";
import { useState } from "react";
import type { GitHubReviewComment, GitHubReviewThread } from "@solir/protocol";
import type { ComposerReference } from "@solir/stave";
import { MessageSquarePlus } from "lucide-react";
import { useSlice, useDispatch } from "../../../primitives/StaveContext";
import { useI18n } from "../../../i18n";
import { Button } from "../../ui/button";
import { MarkdownContent } from "../../MarkdownContent";
import { prLabel, reviewLink, type ReviewProps } from "./usePullRequest";

type CommentProps = ReviewProps & {
  readonly item: GitHubReviewComment;
  readonly thread?: GitHubReviewThread;
};

function commentReference({ m, pr, item, thread }: CommentProps, id: string): ComposerReference {
  const intro = m.t("pr.fixThread", { pr: prLabel(pr) });
  const lines = [intro, reviewLink(item.url)];
  let location = prLabel(pr);
  if (thread) {
    location = thread.path;
    if (thread.line) location += ":" + thread.line;
    lines.push(location, thread.diffHunk);
  }
  const author = "@" + item.author;
  const quote = item.body
    .split("\n")
    .map((line) => "> " + line)
    .join("\n");
  return {
    kind: "review",
    id,
    label: m.t("pr.commentBy", { author }).slice(0, referenceLimits.label),
    subtitle: location.slice(0, referenceLimits.label),
    text: [...lines, author, quote].filter(Boolean).join("\n").slice(0, referenceLimits.text),
  };
}

function CommentGuidance({
  reference,
  disabled,
}: {
  reference: ComposerReference;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const nonce = useSlice((s) => s.composerDraftNonce);
  const refs = useSlice((s) => s.composerReferences);
  const initial = reference.guidance ?? "";
  const [text, setText] = useState(initial);
  const update = (remove: boolean) => {
    let references: readonly ComposerReference[];
    if (remove) references = refs.filter((x) => x.id !== reference.id);
    else
      references = refs.map((x) => {
        if (x !== reference) return x;
        return { ...x, guidance: text.trim() };
      });
    void dispatch({ kind: "composer.references", viewKey, nonce, references });
  };
  const changed = text.trim() !== initial;
  return (
    <section className="space-y-1.5">
      <textarea
        className="block min-h-14 w-full resize-y rounded-lg border border-border bg-background p-2 text-[13px] outline-none focus:border-foreground/40"
        aria-label={t("pr.guidance")}
        placeholder={t("pr.guidancePlaceholder")}
        maxLength={referenceLimits.guidance}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            setText(initial);
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && changed) {
            e.preventDefault();
            update(false);
          }
        }}
      />
      <div className="flex items-center justify-end gap-1">
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => update(true)}>
          {t("pr.removeContext")}
        </Button>
        <Button size="sm" disabled={disabled || !changed} onClick={() => update(false)}>
          {t("pr.saveGuidance")}
        </Button>
      </div>
    </section>
  );
}

export function Comment(props: CommentProps) {
  const { m, pr, item } = props;
  const { t } = m;
  const id = "review:" + prLabel(pr) + ":" + item.id;
  const attached = useSlice((s) => s.composerReferences.find((x) => x.id === id));
  return (
    <article className="min-w-0 space-y-2 px-3 py-2.5">
      <header className="flex items-center gap-2 text-xs">
        <span className="min-w-0 truncate font-medium">{item.author}</span>
        <a
          href={reviewLink(item.url)}
          target="_blank"
          rel="noreferrer"
          className="flex-1 truncate text-muted-foreground hover:underline"
        >
          <time dateTime={item.createdAt}>{reviewTime(m.locale, item.createdAt)}</time>
        </a>
        {!attached && (
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50"
            onClick={() => m.add(commentReference(props, id))}
            disabled={!m.canAdd}
          >
            <MessageSquarePlus className="size-3.5" />
            {t("pr.add")}
          </button>
        )}
      </header>
      <div className="select-text text-[13px] [&_p]:text-[13px]">
        <MarkdownContent content={item.body} />
      </div>
      {attached && (
        <CommentGuidance key={attached.guidance} reference={attached} disabled={!m.canAdd} />
      )}
    </article>
  );
}
