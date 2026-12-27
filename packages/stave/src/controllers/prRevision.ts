import {
  ClefOp,
  GitHubReviewRequestSchema,
  GitHubReviewSchema,
  type GitHubReview,
} from "@solir/protocol";
import type { ReadContext } from "./types";

const revisionFilesAction = "files";

function belongsToReview(snapshot: GitHubReview, result: GitHubReview, sha: string) {
  return (
    result.filesLoaded &&
    result.commitSha === sha &&
    result.revision === snapshot.revision &&
    result.head === snapshot.head &&
    result.status?.number === snapshot.status?.number &&
    result.repository === snapshot.repository &&
    result.threads.length === 0
  );
}
function version(graph: ReadContext) {
  return graph.getState().pullRequest?.data?.revision;
}
export async function readPrRevision(
  graph: ReadContext,
  snapshot: GitHubReview,
  commitSha: string
) {
  const state = graph.getState();
  const { activeProjectId: projectId, activeSessionId: sessionId, sessionViewKey } = state;
  const selected = snapshot.commits.find((c) => c.sha === commitSha);
  const { revision, status } = snapshot;
  if (!projectId || !selected?.parentSha || version(graph) !== revision)
    throw new Error("Commit is unavailable");
  const result = await graph.clef.call({
    op: ClefOp.GITHUB_PR_REVIEW,
    reqSchema: GitHubReviewRequestSchema,
    resSchema: GitHubReviewSchema,
    reqInit: {
      action: revisionFilesAction,
      revision,
      number: status?.number,
      projectId,
      sessionId,
      commitSha,
    },
  });
  const current = graph.getState();
  if (
    current.sessionViewKey !== sessionViewKey ||
    version(graph) !== revision ||
    !belongsToReview(snapshot, result, commitSha)
  )
    throw new Error("Comparison changed");
  return result;
}
