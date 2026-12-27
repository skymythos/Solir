import { openPullRequestState } from "@solir/protocol";
import type { GitHubReview } from "@solir/protocol";

export type PullRequestOperation = "load" | "files" | "reply" | "resolve" | "reopen";
export interface PullRequestView {
  readonly data?: GitHubReview;
  readonly pending?: PullRequestOperation;
  readonly problem?: "changed" | "unknown" | "denied" | "failed";
  readonly reply?: { readonly threadId: string; readonly body: string; readonly revision: string };
  readonly confirmed?: Exclude<PullRequestOperation, "files">;
}

export function threadActionAllowed(
  data: GitHubReview,
  threadId: string,
  action: PullRequestOperation
) {
  const thread = data.threads.find((x) => x.id === threadId);
  if (!thread || data.status?.state !== openPullRequestState) return false;
  if (action === "reply") return thread.canReply;
  if (!thread.canResolve) return false;
  if (thread.resolved) return action === "reopen";
  return action === "resolve";
}
