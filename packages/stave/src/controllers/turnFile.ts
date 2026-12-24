import { sameVersion } from "./reviewController";
import { ClefOp, ProjectDiffRequestSchema, ProjectDiffResponseSchema } from "@solir/protocol";
import { canonicalFilePath, EMPTY_FILE } from "../state/fileDocuments";
import type { FileDocument } from "../state/viewTypes";
import type { ControllerContext } from "./types";

function fromSnapshot(
  result: import("@solir/protocol").MessageShape<typeof ProjectDiffResponseSchema>,
  projectId: string,
  selection: ReturnType<typeof snapshotRequest>,
  path: string
): Partial<FileDocument> {
  const doc = result.snapshot;
  if (!sameVersion({ ...selection, projectId }, result) || doc?.relPath !== path)
    return { error: "unavailable" };
  return {
    content: doc.content,
    revision: doc.revision || null,
    mediaType: doc.mediaType || null,
    isBinary: doc.isBinary,
    redacted: doc.redacted,
    truncated: doc.truncated,
    totalSize: Number(doc.totalSize),
    rawBytes: doc.rawBytes,
  };
}
function snapshotRequest(turn: import("../state/viewTypes").TurnReference) {
  if (turn.commit)
    return { source: "commit", commitSha: turn.id, rootKey: turn.rootKey ?? "", turnId: "" };
  return { source: "turn", turnId: turn.id, rootKey: "", commitSha: "" };
}
export async function loadTurnFile(ctx: ControllerContext, tabId: string) {
  const state = ctx.store.getState();
  const { activeProjectId: projectId, sessionViewKey: viewKey } = state;
  const tab = state.workspaceTabs.find((item) => item.id === tabId);
  if (
    !projectId ||
    tabId !== state.activeWorkspaceTabId ||
    tab?.kind !== "files" ||
    !tab.turn?.side
  )
    return;
  const { sessionId, side, line } = tab.turn;
  const selection = snapshotRequest(tab.turn);
  const path = canonicalFilePath(tab.targetId ?? "");
  const requestId = crypto.randomUUID();
  const initial: FileDocument = {
    ...EMPTY_FILE,
    projectId,
    path,
    requestId,
    highlightLine: line ?? null,
    loading: true,
  };
  const complete = (patch: Partial<FileDocument>) =>
    ctx.store.setState((current) => {
      if (current.sessionViewKey !== viewKey || current.turnFile?.document.requestId !== requestId)
        return current;
      return { turnFile: { viewKey, tabId, document: { ...initial, ...patch, loading: false } } };
    });
  ctx.store.setState({ turnFile: { viewKey, tabId, document: initial } });
  try {
    const result = await ctx.clef.call({
      op: ClefOp.PROJECT_DIFF,
      reqSchema: ProjectDiffRequestSchema,
      resSchema: ProjectDiffResponseSchema,
      reqInit: {
        ...selection,
        projectId,
        sessionId,
        snapshotPath: path,
        beforeSnapshot: side === "before",
      },
    });
    complete(fromSnapshot(result, projectId, selection, path));
  } catch {
    complete({ error: "unavailable" });
  }
}
