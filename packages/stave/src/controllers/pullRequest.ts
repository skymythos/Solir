import {
  ClefOp,
  GitHubReviewRequestSchema,
  GitHubReviewSchema,
  type GitHubReview,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents";
import { updateSessionView } from "../state/sessionView";
import { MAX_REFERENCES, restoreReferences } from "../state/composerReferences";
import { threadActionAllowed, type PullRequestView } from "../state/pullRequest";
import { ClefRpcError } from "../clef/errors";
import { mapGitHubPrStatusResponse } from "../clef/workspaceOpsMappers";
import type { ControllerContext } from "./types";

type Action = ParsedIntentByKind<"githubPr.review">;
type Posting = Extract<NonNullable<PullRequestView["pending"]>, "resolve" | "reply" | "reopen">;

function failure(err: unknown, write: boolean): PullRequestView["problem"] {
  if (err instanceof ClefRpcError) {
    switch (err.reason) {
      case "PR_CHANGED":
        return "changed";
      case "PR_DENIED":
        return "denied";
      case "PR_UNAVAILABLE":
        return "failed";
      case "PR_UNCONFIRMED":
        return "unknown";
    }
  }
  if (write) return "unknown";
  return "failed";
}

function retainedReply(prev: PullRequestView, data: GitHubReview) {
  const reply = prev.reply;
  if (!reply) return;
  if (prev.data?.repository === data.repository && prev.data.status?.number === data.status?.number)
    return reply;
  if (!reply.body.trim()) return;
  return { ...reply, threadId: "", revision: "" };
}

function loaded(prev: PullRequestView, data: GitHubReview): PullRequestView {
  if (prev.pending === "files") {
    if (!data.filesLoaded || data.revision !== prev.data?.revision)
      return { ...prev, pending: undefined, problem: "changed" };
    return { data, reply: prev.reply, confirmed: prev.confirmed };
  }
  if (prev.pending === "reply") return { data, confirmed: "reply" };
  const reply = retainedReply(prev, data);
  if (prev.pending === "load") return { data, reply };
  return { data, reply, confirmed: prev.pending };
}

function target(view: PullRequestView) {
  if (view.pending === "load") return { revision: "", number: 0 };
  return { revision: view.data?.revision, number: view.data?.status?.number };
}

function checkedStatus(result: GitHubReview) {
  if (!result.status || (result.status.hasPr && !result.revision))
    throw new Error("Missing pull request");
  return mapGitHubPrStatusResponse(result.status);
}

async function request(
  ctx: ControllerContext,
  view: PullRequestView,
  threadId?: string,
  body?: string
) {
  const state = ctx.store.getState();
  const { activeProjectId: projectId, activeSessionId: sessionId, sessionViewKey: key } = state;
  const action = view.pending;
  if (!projectId || !action) return;
  const write = action !== "load" && action !== "files";
  const { revision, number } = target(view);
  ctx.store.setState({ pullRequest: view });
  const commit = (next: PullRequestView) =>
    updateSessionView(ctx.store, key, (active) => {
      if (active.pullRequest !== view) return;
      return { pullRequest: next };
    });
  try {
    const result = await ctx.clef.call({
      op: ClefOp.GITHUB_PR_REVIEW,
      reqSchema: GitHubReviewRequestSchema,
      resSchema: GitHubReviewSchema,
      reqInit: { projectId, sessionId, action, revision, number, threadId, body },
      timeoutMs: 30000,
    });
    const next = loaded(view, result);
    if (next.problem) return commit(next);
    const githubPrStatus = checkedStatus(result);
    const session = ctx.store.getState();
    if (session.sessionViewKey === key && session.pullRequest === view)
      ctx.store.setState({ githubPrStatus });
    commit(next);
  } catch (err) {
    commit({ ...view, pending: undefined, problem: failure(err, write) });
  }
}

function writeReview(ctx: ControllerContext, action: Posting, id: string, prev: PullRequestView) {
  if (!prev.data || prev.problem || !threadActionAllowed(prev.data, id, action)) return;
  if (action !== "reply")
    return request(ctx, { ...prev, pending: action, confirmed: undefined }, id);
  const reply = prev.reply;
  if (
    !reply ||
    reply.revision !== prev.data.revision ||
    id !== reply.threadId ||
    !reply.body.trim()
  )
    return;
  return request(ctx, { ...prev, pending: "reply", confirmed: undefined }, id, reply.body);
}

export function pullRequestReview(ctx: ControllerContext, intent: Action) {
  const state = ctx.store.getState();
  const prev = state.pullRequest ?? {};
  if (prev.pending || intent.viewKey !== state.sessionViewKey) return;
  const { action } = intent;
  if (action === "load")
    return request(ctx, { ...prev, problem: undefined, pending: "load", confirmed: undefined });
  if (action === "cancel")
    return ctx.store.setState({ pullRequest: { ...prev, reply: undefined } });
  return reviewAction(ctx, intent, prev);
}
function reviewAction(ctx: ControllerContext, intent: Action, prev: PullRequestView) {
  const { action } = intent;
  if (action === "cancel" || action === "load") return;
  const id = intent.threadId ?? "";
  const revision = prev.data?.revision;
  if (!revision || revision !== intent.revision) return;
  if (action === "files") return requestFiles(ctx, prev);
  if (action === "edit") return editReply(ctx, prev, intent, revision);
  if (action === "add") return attachReview(ctx, intent.reference);
  return writeReview(ctx, action, id, prev);
}

function requestFiles(ctx: ControllerContext, prev: PullRequestView) {
  if (prev.problem || prev.data?.filesLoaded || !prev.data?.files.length) return;
  return request(ctx, { ...prev, pending: "files" });
}

function editReply(
  ctx: ControllerContext,
  prev: PullRequestView,
  intent: Action,
  revision: string
) {
  const { threadId = "", body = "" } = intent;
  if (prev.reply && prev.reply.threadId !== threadId) return;
  if (!prev.data || !threadActionAllowed(prev.data, threadId, "reply")) return;
  const reply = { threadId, body, revision };
  ctx.store.setState({ pullRequest: { ...prev, reply, confirmed: undefined } });
}

function attachReview(ctx: ControllerContext, input: Action["reference"]) {
  const state = ctx.store.getState();
  if (state.composerSending || state.composerReview) return;
  const [ref] = restoreReferences([input]);
  if (!ref || !["checks", "review"].includes(ref.kind)) return;
  const references = new Map(state.composerReferences.map((x) => [x.id, x]));
  if (!references.has(ref.id) && references.size >= MAX_REFERENCES)
    return ctx.showToast(ctx.i18n.t("web:mention.max"));
  references.set(ref.id, ref);
  ctx.store.setState({
    composerReferences: [...references.values()],
    composerDraftNonce: state.composerDraftNonce + 1,
    fullComposerCollapsed: false,
  });
  ctx.showToast(ctx.i18n.t("web:pr.added"));
}
