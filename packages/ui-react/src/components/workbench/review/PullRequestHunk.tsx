import type { GitHubReviewThread } from "@solir/protocol";
import { ChevronDown } from "lucide-react";
import { cn } from "../../../lib/utils";
import type { ReviewModel } from "./usePullRequest";

const previewHunkLines = 12;

export function ThreadHeader({
  thread,
  m,
  open,
  toggle,
}: {
  thread: GitHubReviewThread;
  m: ReviewModel;
  open: boolean;
  toggle: () => void;
}) {
  const { t } = m;
  return (
    <header className="flex min-w-0 items-center gap-1.5 bg-secondary/35 px-2 py-2 text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-label={thread.path}
        className="cursor-pointer"
        onClick={toggle}
      >
        <ChevronDown className={cn("size-3.5", !open && "-rotate-90")} />
      </button>
      <button
        type="button"
        title={t("pr.viewLocal")}
        onClick={() => m.open(thread.path, thread.line || undefined)}
        className="min-w-0 flex-1 cursor-pointer truncate text-left font-mono hover:underline"
      >
        {thread.path}
        {thread.line > 0 && ":" + thread.line}
      </button>
      {thread.outdated && <span className="text-muted-foreground">{t("pr.outdated")}</span>}
      {thread.resolved && <span className="text-[var(--ok)]">{t("pr.resolved")}</span>}
    </header>
  );
}
export function ThreadHunk({ thread }: { thread: GitHubReviewThread }) {
  return (
    <>
      {" "}
      {thread.diffHunk && (
        <pre className="solir-thin-scroll max-h-48 overflow-auto bg-secondary/20 px-3 py-2 font-mono text-[11px] leading-5 select-text">
          {thread.diffHunk
            .split("\n")
            .slice(-previewHunkLines)
            .map((line, i) => (
              <span
                className={cn(
                  "block",
                  line.startsWith("+") && "bg-emerald-500/10",
                  line.startsWith("-") && "bg-red-500/10"
                )}
                key={i}
              >
                {line}
              </span>
            ))}
        </pre>
      )}
    </>
  );
}
