import { commitWidth } from "@solir/protocol";
import { useState } from "react";
import { CircleCheck, GitMerge } from "lucide-react";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";

export function VerifiedChangeBar() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const session = useSlice((s) => s.sessions.find((x) => x.id === s.activeSessionId));
  const busy = useSlice((s) => s.isStreaming);
  const [pending, setPending] = useState(false);
  const change = session?.verifiedChange;
  if (!change || !session) return null;
  const sessionId = session.id;
  const { commit, targetBranch, files, branch, check } = change;
  async function merge() {
    setPending(true);
    try {
      await dispatch({ kind: "session.mergeVerified", sessionId, commit });
    } finally {
      setPending(false);
    }
  }
  return (
    <div
      data-testid="verified-change"
      className="flex items-start gap-3 rounded-xl border bg-card px-3 py-2 mb-2 text-xs"
    >
      <details className="min-w-0 flex-1">
        <summary className="flex cursor-pointer items-center gap-2 py-1.5">
          <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-emerald-500" />
          <span className="truncate">{t("thread.verified")}</span>
          <code className="truncate text-muted-foreground">
            {commit.slice(0, commitWidth.standard)} → {targetBranch}
          </code>
        </summary>
        <div className="max-h-36 overflow-y-auto break-all font-mono text-muted-foreground">
          <div>{branch}</div>
          {files.map((file) => (
            <div key={file}>{file}</div>
          ))}
          <div className="mt-1 whitespace-pre-wrap">{check}</div>
        </div>
      </details>
      <Button size="sm" disabled={pending || busy} onClick={() => void merge()}>
        <GitMerge aria-hidden="true" className="size-3.5" />
        {t("thread.merge")}
      </Button>
    </div>
  );
}
