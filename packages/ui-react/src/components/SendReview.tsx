import { useState } from "react";
import type { GitStatusSummary } from "@solir/protocol";
import type { StaveState } from "@solir/stave";
import { ArrowRight, GitBranch, FolderGit2 } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "./CliBrandIcon";
import { Textarea } from "./ui/primitives";
import { Button } from "./ui/button";

type Review = Pick<
  NonNullable<StaveState["composerReview"]>,
  "id" | "baseline" | "handoff" | "fromCli" | "toCli" | "attachments"
>;
export function ActiveSendReview() {
  const review = useSlice((s) => s.composerReview);
  if (!review) return null;
  return <SendReview key={review.id} review={review} />;
}
type Origin = "current" | "head";

function TrackedFiles({ status }: { readonly status: GitStatusSummary }) {
  const { t } = useI18n();
  if (!status.files.some((file) => !file.untracked)) return null;
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-muted-foreground">{t("reviewSend.changes")}</summary>
      <ul className="mt-2 max-h-32 overflow-auto rounded-md bg-secondary/50 p-2 font-mono text-[11px]">
        {status.files
          .filter((f) => !f.untracked)
          .map((file) => (
            <li key={file.path} className="flex gap-2 py-0.5">
              <span className="font-bold">
                {file.stagedCode}
                {file.unstagedCode}
              </span>
              <span className="flex-1 break-all">{file.path}</span>
              <span className="text-[var(--ok)]">+{file.additions}</span>
              <span className="text-destructive">−{file.deletions}</span>
            </li>
          ))}
      </ul>
    </details>
  );
}
function SourceReview({
  status,
  origin,
  setOrigin,
  untracked,
  setUntracked,
}: {
  readonly status: GitStatusSummary;
  readonly origin: Origin;
  readonly setOrigin: (value: Origin) => void;
  readonly untracked: readonly string[];
  readonly setUntracked: (value: string[]) => void;
}) {
  const { t } = useI18n();
  const staged = status.files.filter((f) => !f.untracked && f.stagedCode.trim()).length;
  const edited = status.files.filter((f) => !f.untracked && f.unstagedCode.trim()).length;
  const extra = status.files.filter((f) => f.untracked);
  const toggle = (p: string) => {
    if (untracked.includes(p)) return setUntracked(untracked.filter((v) => v !== p));
    setUntracked([...untracked, p]);
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-[13px] font-medium">
        <GitBranch className="size-4 text-muted-foreground" />
        {status.branch}
        <code className="truncate text-xs text-muted-foreground">{status.headSha.slice(0, 9)}</code>
      </div>
      {!status.files.length && (
        <p className="text-xs text-muted-foreground">{t("reviewSend.clean")}</p>
      )}
      {status.files.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">{t("reviewSend.location")}</p>
          <p className="text-xs text-muted-foreground">
            {t("reviewSend.counts", { staged, edited, extra: extra.length })}
          </p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {(["head", "current"] as const).map((value) => (
              <label
                key={value}
                className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[13px] has-checked:border-primary/60 has-checked:bg-muted/40"
              >
                <input
                  className="accent-foreground"
                  type="radio"
                  name="baseline"
                  data-testid={`baseline-${value}`}
                  value={value}
                  checked={origin === value}
                  onChange={() => setOrigin(value)}
                />
                {t(({ current: "reviewSend.current", head: "reviewSend.head" } as const)[value])}
              </label>
            ))}
          </div>
          <TrackedFiles status={status} />

          {origin === "current" && (
            <>
              <p className="text-xs text-muted-foreground">{t("reviewSend.currentHint")}</p>
              {extra.length > 0 && (
                <fieldset>
                  <legend className="text-xs font-medium">{t("reviewSend.include")}</legend>
                  <div className="mt-1 max-h-36 overflow-auto">
                    {extra.map((file) => (
                      <label
                        key={file.path}
                        className="flex cursor-pointer items-center gap-2 py-1 font-mono text-[11px] break-all"
                      >
                        <input
                          className="accent-foreground"
                          type="checkbox"
                          value={file.path}
                          checked={untracked.includes(file.path)}
                          onChange={() => toggle(file.path)}
                        />
                        {file.path}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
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
  const dir = useSlice(
    (s) =>
      s.sessions.find((x) => x.id === s.activeSessionId)?.worktreePath ||
      s.projects.find((p) => p.id === s.activeProjectId)?.dir
  );
  const sending = useSlice((s) => s.composerSending);
  const [origin, setOrigin] = useState<Origin>("head");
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
          <SourceReview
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
          <CliBrandIcon cliId={review.fromCli} />
          {resolveCliDisplayName(review.fromCli)}
          <ArrowRight className="size-3.5 text-muted-foreground" />
        </>
      )}
      {review.handoff && (
        <>
          <CliBrandIcon cliId={review.toCli} />
          {resolveCliDisplayName(review.toCli)}
        </>
      )}
      {!review.handoff && t("reviewSend.title")}
    </div>
  );
}
