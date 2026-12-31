import { useCallback, useState } from "react";
import { CircleCheck, FileText, GitBranch, GitPullRequest } from "lucide-react";
import {
  ClefOp,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  turnStatus,
  type DiffFileSummary,
  type SessionSummary,
} from "@solir/protocol";
import { isLocalSession, projectWorkspaceRoot, type StaveState } from "@solir/stave";
import { useI18n } from "../i18n";
import { openTurn } from "../lib/turnTab";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { Button } from "./ui/button";

type FileStat = Pick<DiffFileSummary, "path" | "added" | "deleted">;
interface ReceiptProps {
  readonly projectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly isolated: boolean;
  readonly branch: string;
  readonly ownerId: string;
  readonly mainId: string;
}

function useChanges({ projectId, sessionId, turnId }: ReceiptProps) {
  const graph = useStaveGraph();
  const [files, setFiles] = useState<readonly FileStat[]>([]);
  const read = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      let active = true;
      void graph.clef
        .call({
          op: ClefOp.PROJECT_DIFF,
          reqSchema: ProjectDiffRequestSchema,
          reqInit: { projectId, sessionId, source: "turn", turnId },
          resSchema: ProjectDiffResponseSchema,
        })
        .then((result) => {
          if (
            !active ||
            result.source !== "turn" ||
            result.turnId !== turnId ||
            result.projectId !== projectId
          )
            return;
          setFiles(result.files.map(({ path, added, deleted }) => ({ path, added, deleted })));
        })
        .catch(() => {
          if (active) setFiles([]);
        });
      return () => {
        active = false;
      };
    },
    [graph, projectId, sessionId, turnId]
  );
  return { files, read };
}

function canSeedVerification(state: StaveState, ownerId: string, branch: string) {
  const owner = state.sessions.find((entry) => entry.id === ownerId);
  if (!owner || projectWorkspaceRoot(state, owner)?.branch !== branch) return false;
  return (
    !state.composerDraft &&
    !state.composerQuote &&
    !state.composerReferences.length &&
    !state.composerAttachments.length &&
    !state.composerMountedSkills.length &&
    !state.composerMountedMcps.length
  );
}

function VerificationLink({ mainId, projectId, ownerId, branch }: ReceiptProps) {
  const graph = useStaveGraph();
  const { t } = useI18n();
  const main = useSlice((s) => s.sessions.find((item) => item.id === mainId));
  if (!main || !isLocalSession(main) || main.projectId !== projectId || !branch) return null;
  const verified = main.verifiedChange?.sources?.some((source) => source.threadId === ownerId);
  const command = "/verify " + branch;
  async function visit() {
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: mainId });
    const state = graph.getState();
    if (verified || state.activeProjectId !== projectId || state.activeSessionId !== mainId) return;
    if (
      state.composerSending ||
      state.composerReview ||
      state.isStreaming ||
      !canSeedVerification(state, ownerId, branch)
    )
      return;
    await graph.dispatcher.dispatch({ kind: "composer.seedDraft", text: command });
  }
  return (
    <Button variant="ghost" size="sm" className="min-w-0" onClick={() => void visit()}>
      <GitPullRequest />
      {t((verified && "workspaceReceipt.review") || "workspaceReceipt.verify")}
      {!verified && <code className="truncate">{command}</code>}
    </Button>
  );
}

function TurnReceipt(props: ReceiptProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { files, read } = useChanges(props);
  const turn = { sessionId: props.sessionId, id: props.turnId };
  if (!files.length) return <div hidden ref={read} />;
  return (
    <div
      data-testid="workspace-receipt"
      className="mb-2 rounded-xl border bg-card px-3 py-2 text-xs"
    >
      <div className="flex items-center gap-2 border-b border-border pb-2">
        {props.isolated && <GitPullRequest className="size-3.5 text-violet-400" />}
        {!props.isolated && <CircleCheck className="size-3.5 text-emerald-500" />}
        <span className="shrink-0 font-medium">
          {t((props.isolated && "workspaceReceipt.isolated") || "workspaceReceipt.original")}
        </span>
        {props.branch && (
          <span className="ml-auto inline-flex min-w-0 items-center gap-1 text-muted-foreground">
            <GitBranch className="size-3.5 shrink-0" />
            <span className="truncate">{props.branch}</span>
          </span>
        )}
      </div>
      <div className="max-h-28 overflow-y-auto py-1">
        {files.map((file) => (
          <button
            type="button"
            key={file.path}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md py-2 font-mono hover:bg-muted"
            onClick={() => openTurn(dispatch, t, turn, { path: file.path })}
          >
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="mr-auto truncate">{file.path}</span>
            {file.added > 0 && (
              <span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span>
            )}
            {file.deleted > 0 && (
              <span className="text-red-600 dark:text-red-400">−{file.deleted}</span>
            )}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        {props.isolated && <VerificationLink {...props} />}
        <Button size="sm" variant="outline" onClick={() => openTurn(dispatch, t, turn)}>
          {t("review.viewTurn")}
        </Button>
      </div>
    </div>
  );
}

const finished = new Set<string>([turnStatus.done, turnStatus.failed, turnStatus.stopped]);
function reviewableRun(session: SessionSummary) {
  const run = session.latestRun;
  if (run?.runId && run.sessionId === session.id && finished.has(run.status)) return run;
}

export function receiptWorkspace(state: StaveState, session: SessionSummary) {
  if (!session.parentSessionId) return projectWorkspaceRoot(state, session);
  if (!isLocalSession(session) || session.sideChat || session.clusterId) return;
  if (!session.workspaceId || session.worktreeMode !== "linked") return;
  const parent = state.sessions.find(
    (item) => item.id === session.parentSessionId && item.projectId === session.projectId
  );
  if (!parent) return;
  const root = projectWorkspaceRoot(state, parent);
  if (root?.id === session.workspaceId) return root;
}

export function WorkspaceReceipt({ session }: { readonly session: SessionSummary }) {
  const root = useSlice((state) => receiptWorkspace(state, session));
  const project = useSlice((s) => s.projects.find((row) => row.id === s.activeProjectId));
  const ready = useSlice(
    (s) => s.connected && !s.isStreaming && !s.composerSending && s.activeSessionId === session.id
  );
  const run = reviewableRun(session);
  if (!ready || !root || !run || !project?.isGitRepo || !project.mainSessionId) return null;
  const isolated = root.id !== project.mainSessionId;
  return (
    <TurnReceipt
      key={JSON.stringify([project.id, root.id, session.id, session.epoch, run.runId])}
      sessionId={session.id}
      ownerId={root.id}
      turnId={run.runId}
      projectId={project.id}
      mainId={project.mainSessionId}
      isolated={isolated}
      branch={root.branch || (!isolated && project.branch) || ""}
    />
  );
}
