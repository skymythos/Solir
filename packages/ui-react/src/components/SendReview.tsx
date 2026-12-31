import { useState } from "react";
import { WorkspaceSourceReview, type Origin } from "./WorkspaceSourceReview";
import type { StaveState } from "@solir/stave";
import { ArrowRight, FolderGit2 } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "./CliBrandIcon";
import { Textarea } from "./ui/primitives";
import { Button } from "./ui/button";

type Review = Pick<
  NonNullable<StaveState["composerReview"]>,
  | "id"
  | "baseline"
  | "sourceDirectory"
  | "linkedSource"
  | "handoff"
  | "fromCli"
  | "toCli"
  | "attachments"
>;
export function ActiveSendReview() {
  const review = useSlice((s) => s.composerReview);
  if (!review) return null;
  return <SendReview key={review.id} review={review} />;
}
function Handoff({
  text,
  setText,
}: {
  readonly text: string;
  readonly setText: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <details>
      <summary className="cursor-pointer text-xs text-muted-foreground">
        {t("reviewSend.summary")}
      </summary>
      <Textarea
        onKeyDown={(e) => {
          if (e.key === "Escape") e.currentTarget.closest("details")?.removeAttribute("open");
        }}
        id="handoff-summary"
        aria-label={t("reviewSend.summary")}
        spellCheck={false}
        className="mt-1 max-h-72 min-h-36 text-[13px] leading-relaxed"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </details>
  );
}

export function SendReview({ review }: { readonly review: Review }) {
  const dispatch = useDispatch();

  const { t } = useI18n();
  const dir = review.sourceDirectory;
  const sending = useSlice((s) => s.composerSending);
  const [origin, setOrigin] = useState<Origin>(() => {
    if (review.linkedSource && review.baseline?.files.length) return "current";
    return "head";
  });
  const [untracked, setUntracked] = useState<string[]>([]);
  const [handoff, setHandoff] = useState(review.handoff);
  const cancel = () => {
    if (!sending) void dispatch({ kind: "composer.cancelSend", id: review.id });
  };
  const confirm = () => {
    if (sending) return;
    const selected: string[] = [];
    if (origin === "current") selected.push(...untracked);
    void dispatch({
      kind: "composer.confirmSend",
      id: review.id,
      handoff,
      baseline: origin,
      untracked: selected,
    });
  };
  return (
    <section
      data-testid="send-review"
      aria-label={t("reviewSend.title")}
      className="rounded-2xl border border-border/70 bg-card px-3.5 py-3 text-card-foreground shadow-sm"
    >
      <ReviewTitle review={review} />
      <div className="min-h-0 max-h-[35vh] space-y-2 overflow-y-auto">
        {review.baseline && dir && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <FolderGit2 className="size-3.5 shrink-0" />
            <span className="break-all">{dir}</span>
          </div>
        )}
        {review.baseline && (
          <WorkspaceSourceReview
            status={review.baseline}
            origin={origin}
            setOrigin={setOrigin}
            untracked={untracked}
            setUntracked={setUntracked}
          />
        )}
        {review.handoff && <Handoff text={handoff} setText={setHandoff} />}
        {review.attachments.map((a) => (
          <div key={a} className="truncate text-xs">
            {a.split("/").pop()}
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto max-w-72 text-xs text-muted-foreground">
          {t("reviewSend.desc", { tool: resolveCliDisplayName(review.toCli) })}
        </span>
        <Button variant="outline" disabled={sending} onClick={cancel}>
          {t("newProject.cancel")}
        </Button>
        <Button
          disabled={sending || Boolean(review.handoff && !handoff.trim())}
          data-testid="confirm-send"
          onClick={confirm}
        >
          {t("reviewSend.continue")}
        </Button>
      </div>
    </section>
  );
}

function ReviewTitle({ review }: { readonly review: Review }) {
  const { t } = useI18n();
  return (
    <div className="mb-2 flex items-center gap-2 text-[13px] font-medium">
      {review.handoff && review.fromCli && review.fromCli !== review.toCli && (
        <>
          <CliBrandIcon monochrome cliId={review.fromCli} />
          {resolveCliDisplayName(review.fromCli)}
          <ArrowRight className="size-3.5 text-muted-foreground" />
        </>
      )}
      {review.handoff && (
        <>
          <CliBrandIcon monochrome cliId={review.toCli} />
          {resolveCliDisplayName(review.toCli)}
        </>
      )}
      {!review.handoff && t("reviewSend.title")}
    </div>
  );
}
