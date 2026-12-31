import { commitWidth } from "@solir/protocol";
import { localProjectMain, verificationCurrent, type StaveState } from "@solir/stave";
import { useState } from "react";
import { CircleCheck, CircleHelp, GitMerge } from "lucide-react";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { useProjectRefresh } from "./ui/useProjectRefresh";
import { Button } from "./ui/button";
import { WorkspaceReceipt } from "./WorkspaceReceipt";

function currentOffer(state: StaveState) {
  const main = localProjectMain(state);
  return !!main && state.connected && verificationCurrent(main, state);
}

function confirmedProject(
  state: StaveState,
  sessionId: string,
  commit: string,
  verificationRunId: string
) {
  const main = localProjectMain(state);
  if (!currentOffer(state) || main?.id !== sessionId) return;
  if (
    main.verifiedChange?.commit !== commit ||
    main.verifiedChange.verificationRunId !== verificationRunId
  )
    return;
  return main.projectId;
}

function CheckLabel({ current }: { readonly current: boolean }) {
  const { t } = useI18n();
  if (!current)
    return (
      <>
        <CircleHelp aria-hidden="true" className="size-4 shrink-0 text-amber-600" />
        <span className="truncate">{t("threads.inspect")}</span>
      </>
    );
  return (
    <>
      <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-emerald-500" />
      <span className="truncate" title={t("thread.verified")}>
        {t("threads.verifiedLocal")}
      </span>
    </>
  );
}

export function VerifiedChangeBar() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const monitor = useProjectRefresh("projectConfig.get", true);
  const current = useSlice(currentOffer);
  const session = useSlice((s) => s.sessions.find((x) => x.id === s.activeSessionId));
  const busy = useSlice((s) => s.isStreaming);
  const [pending, setPending] = useState(false);
  const change = session?.verifiedChange;
  if (!session) return null;
  if (!change) return <WorkspaceReceipt session={session} />;
  const sessionId = session.id;
  const { commit, targetBranch, files, branch, check, verificationRunId } = change;
  async function merge() {
    if (!verificationRunId) return;
    const projectId = confirmedProject(graph.getState(), sessionId, commit, verificationRunId);
    if (!projectId) return;
    setPending(true);
    try {
      await dispatch({ kind: "session.mergeVerified", sessionId, commit, verificationRunId });
      if (localProjectMain(graph.getState())?.id === sessionId)
        await dispatch({ kind: "projectConfig.get", projectId });
    } finally {
      setPending(false);
    }
  }
  return (
    <div
      key={JSON.stringify([verificationRunId, commit])}
      ref={monitor}
      data-testid="verified-change"
      className="flex items-start gap-3 rounded-xl border bg-card px-3 py-2 mb-2 text-xs"
    >
      <details className="min-w-0 flex-1">
        <summary className="flex cursor-pointer items-center gap-2 py-1.5">
          <CheckLabel current={current} />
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
      <Button size="sm" disabled={pending || busy || !current} onClick={() => void merge()}>
        <GitMerge aria-hidden="true" className="size-3.5" />
        {t("thread.merge")}
      </Button>
    </div>
  );
}
