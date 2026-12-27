import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  create,
  fromBinary,
  GitHubReviewRequestSchema,
  GitHubReviewSchema,
  toBinary,
} from "@solir/protocol";
import { sessionId, setup } from "./testSupport/continuity";
import { draftPrompt, restoreReferences } from "./state/composerReferences";

function review(revision: string, number = 17, filesLoaded = false) {
  return toBinary(
    GitHubReviewSchema,
    create(GitHubReviewSchema, {
      revision,
      repository: "example/work",
      filesLoaded,
      files: [{ path: "README.md" }],
      status: { hasPr: true, state: "OPEN", number },
      threads: [
        { id: "one", canReply: true, canResolve: true },
        { id: "two", canReply: true },
      ],
    })
  );
}
const kind = "githubPr.review";
describe("Explicit review delivery", () => {
  it("retains the body, pins the visible revision and sends one reply per confirmation", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, handlers, requests, reply, paused } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.GITHUB_PR_REVIEW;
    handlers[op] = () => review("a");
    const viewKey = state().sessionViewKey;
    const thread = { kind, viewKey, threadId: "one", revision: "a" } as const;
    await dispatch({ kind, viewKey, action: "load" });
    await dispatch({ ...thread, action: "edit", body: "Reviewed" });
    await dispatch({ ...thread, action: "edit", threadId: "two", body: "Other" });
    handlers[op] = () => review("b");
    await dispatch({ kind, viewKey, action: "load" });
    expect(state().pullRequest?.reply).toEqual({
      threadId: "one",
      revision: "a",
      body: "Reviewed",
    });
    const current = { ...thread, revision: "b" };
    await dispatch({ ...current, action: "reply" });
    await dispatch({ ...thread, action: "resolve" });
    await dispatch({ ...current, action: "resolve", threadId: "two" });
    expect(requests(op)).toHaveLength(2);
    await dispatch({ ...current, action: "edit", body: "Reviewed" });
    paused.add(op);
    const post = dispatch({ ...current, action: "reply" });
    await dispatch({ ...current, action: "reply" });
    expect(requests(op)).toHaveLength(3);
    const sent = requests(op)[2];
    if (!sent) throw new Error("Reply missing");
    expect(fromBinary(GitHubReviewRequestSchema, sent.payload)).toMatchObject({
      threadId: "one",
      sessionId,
      number: 17,
      revision: "b",
      body: "Reviewed",
      action: "reply",
    });
    reply(sent.reqId, review("c"));
    await post;
    expect(state().pullRequest?.confirmed).toBe("reply");
    expect(state().pullRequest?.reply).toBeUndefined();
  });
  it("adds a selected excerpt to the active draft without sending anything", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, handlers, requests } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.GITHUB_PR_REVIEW;
    handlers[op] = () => review("a");
    const viewKey = state().sessionViewKey;
    await dispatch({ kind: "composer.edit", viewKey, text: "Keep" });
    await dispatch({ kind, viewKey, action: "load" });
    const reference = {
      id: "review:one",
      kind: "review",
      label: "Comment",
      text: "Check this",
    } as const;
    const add = { kind, viewKey, action: "add", revision: "a", reference } as const;
    await dispatch({ ...add, viewKey: "another" });
    expect(state().composerReferences).toHaveLength(0);
    await dispatch(add);
    await dispatch(add);
    expect(state().composerDraft).toEqual("Keep");
    expect(state().composerReferences).toEqual([reference]);
    expect(requests(op)).toHaveLength(1);
    expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });
});

it("keeps check context separate from guidance, pasted content and the user's own words", () => {
  const attachments = [
    {
      id: "check:one",
      kind: "checks",
      label: "Failure",
      text: "Fix CI",
      subtitle: "lint",
      guidance: "Invalid",
    },
    {
      id: "review:two",
      kind: "review",
      label: "Comment",
      text: "Revise",
      subtitle: "README.md",
      guidance: "Keep the title",
    },
  ];
  const restored = restoreReferences(attachments);
  expect(restored[0]?.guidance).toBeUndefined();
  expect(restored[1]).toEqual(attachments[1]);
  expect(draftPrompt("My notes", restored)).toEqual(
    "My notes\n\nFix CI\n\nRevise\n\nGuidance\n\nKeep the title"
  );
  expect(draftPrompt("My notes", restored.slice(1))).not.toContain("Fix CI");
});

it("retains a detached draft without making it transferable to another pull request", async ({
  onTestFinished,
}) => {
  const { graph, state, dispatch, handlers, requests } = await setup();
  onTestFinished(() => graph.dispose());
  const op = ClefOp.GITHUB_PR_REVIEW;
  handlers[op] = () => review("a");
  const viewKey = state().sessionViewKey;
  await dispatch({ kind, viewKey, action: "load" });
  await dispatch({
    kind,
    viewKey,
    action: "edit",
    revision: "a",
    threadId: "one",
    body: "Keep this",
  });
  handlers[op] = () => review("b", 29);
  await dispatch({ kind, viewKey, action: "load" });
  expect(state().pullRequest?.reply).toEqual({ body: "Keep this", revision: "", threadId: "" });
  await dispatch({ kind, viewKey, action: "reply", revision: "b", threadId: "one" });
  expect(requests(op)).toHaveLength(2);
  await dispatch({ kind, viewKey, action: "cancel" });
  expect(state().pullRequest?.reply).toBeUndefined();
});

it("pins file comparisons to the reviewed head and never presents stale content", async ({
  onTestFinished,
}) => {
  const { graph, state, dispatch, handlers, requests } = await setup();
  onTestFinished(() => graph.dispose());
  const op = ClefOp.GITHUB_PR_REVIEW;
  handlers[op] = () => review("a");
  const viewKey = state().sessionViewKey;
  await dispatch({ kind, viewKey, action: "load" });
  const read = { kind, viewKey, action: "files", revision: "a" } as const;
  await dispatch({ ...read, revision: "old" });
  expect(requests(op)).toHaveLength(1);
  handlers[op] = () => review("b", 17, true);
  await dispatch(read);
  expect(state().pullRequest?.problem).toBe("changed");
  expect(state().pullRequest?.data?.filesLoaded).toBe(false);
  await dispatch(read);
  expect(requests(op)).toHaveLength(2);
  handlers[op] = () => review("c");
  await dispatch({ kind, viewKey, action: "load" });
  handlers[op] = () => review("c", 17, true);
  await dispatch({ ...read, revision: "c" });
  await dispatch({ ...read, revision: "c" });
  expect(requests(op)).toHaveLength(4);
  expect(state().pullRequest?.data?.filesLoaded).toBe(true);
  expect(state().pullRequest?.confirmed).toBeUndefined();
});
