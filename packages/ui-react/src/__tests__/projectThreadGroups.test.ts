import {
  create,
  SessionSchema,
  ThreadPullRequestPhase as Phase,
  type SessionSummary,
} from "@solir/protocol";
import type { ProjectThread } from "@solir/stave";
import { describe, expect, it } from "vite-plus/test";
import { groupProjectThreads, projectThreadGroup } from "../lib/projectThreadGroups";

function thread(status: ProjectThread["status"], title: string = status): ProjectThread {
  return { id: title, title, requestRunId: "main-turn", status };
}

function observed(...phases: Phase[]): ProjectThread {
  const boundPrUrls = phases.map((_, i) => "https://github.com/org/repo/pull/" + (i + 1));
  const session = create(SessionSchema, {
    latestRun: { sessionId: "child", runId: "current", status: "done" },
    threadPullRequests: phases.map((phase, i) => ({
      phase,
      url: boundPrUrls[i],
      headSha: "abc",
      runId: "current",
    })),
  });
  const child: SessionSummary = {
    id: "child",
    title: "Prepare docs",
    projectId: "project",
    parentSessionId: "parent",
    cli: "codex",
    epoch: 1,
    lastSeq: 10,
    eventCount: 10,
    pendingApproval: false,
    permissionMode: "standard",
    updatedAt: "",
    boundPrUrls,
    latestRun: session.latestRun,
    threadPullRequests: session.threadPullRequests,
  };
  return { ...thread("completed"), child };
}

describe("Project overview", () => {
  it("keeps missing edits, failures and approvals out of review and completed work", () => {
    const attention = [
      thread("failed"),
      thread("no_changes"),
      thread("waiting_approval"),
      thread("inspect"),
    ];
    const localChanges = [thread("review"), thread("verified")];
    const working = [thread("running"), thread("stopping")];
    const suggested = [thread("pending")];
    const idle = [
      thread("interrupted"),
      thread("unavailable"),
      thread("idle"),
      thread("completed"),
    ];
    const rows = [...suggested, ...idle, ...localChanges, ...attention, ...working];
    expect(groupProjectThreads(rows, "")).toEqual({
      review: [],
      waiting: attention,
      working,
      landing: [],
      suggested,
      idle: [...idle, ...localChanges],
      resolved: [],
    });
  });

  it.each(["review", "verified"] as const)(
    "distinguishes %s changes from a PR waiting on a reviewer",
    (status) => {
      const local = { ...thread(status) };
      const ready = { ...observed(Phase.REVIEW), status };
      const landing = { ...observed(Phase.LANDING), status };
      const merged = { ...observed(Phase.MERGED), status };
      const groups = groupProjectThreads([local, ready, landing, merged], "");
      expect(groups.idle).toEqual([local]);
      expect(groups.review).toEqual([ready]);
      expect(groups.landing).toEqual([landing]);
      expect(groups.resolved).toEqual([merged]);
    }
  );

  it("groups live PRs and waits for every bound request before resolving a thread", () => {
    const review = observed(Phase.LANDING, Phase.REVIEW);
    const landing = observed(Phase.MERGED, Phase.LANDING);
    const partial = observed(Phase.MERGED, Phase.UNSPECIFIED);
    const resolved = observed(Phase.MERGED, Phase.MERGED);
    const grouped = groupProjectThreads([review, landing, partial, resolved], "");
    expect(grouped.review).toEqual([review]);
    expect(grouped.landing).toEqual([landing]);
    expect(grouped.idle).toEqual([partial]);
    expect(grouped.resolved).toEqual([resolved]);
    const reopened = { child: { runId: "current", reopenedAt: 10 } };
    expect(groupProjectThreads([resolved], "", reopened, 20).idle).toEqual([resolved]);
  });

  it("keeps live execution, unrelated URLs and later runs out of a previous merge", () => {
    const row = observed(Phase.MERGED);
    if (!row.child?.latestRun) throw new Error("missing child");
    const stale = {
      ...row,
      child: { ...row.child, boundPrUrls: ["https://github.com/org/repo/pull/7"] },
    };
    const updated = create(SessionSchema, { latestRun: { sessionId: "child", runId: "next" } });
    const next = { ...row, child: { ...row.child, latestRun: updated.latestRun } };
    const working = { ...row, status: "running" } as const;
    const waiting = { ...row, status: "waiting_approval" } as const;
    const grouped = groupProjectThreads([working, waiting, stale, next], "");
    expect(grouped.working).toEqual([working]);
    expect(grouped.waiting).toEqual([waiting]);
    expect(grouped.idle).toEqual([stale, next]);
    expect(grouped.resolved).toEqual([]);
  });

  it("filters without changing assignments or losing attention state in the header", () => {
    const blocked = thread("waiting_approval", "Approve database read");
    const retry = thread("running", "Investigate Safari login");
    const rows = [blocked, retry];
    const showing = groupProjectThreads(rows, "  safARI  ");
    expect(showing.working).toEqual([retry]);
    expect(showing.waiting).toEqual([]);
    expect(projectThreadGroup(blocked.status)).toBe("waiting");
    expect(groupProjectThreads(rows, "").waiting).toEqual([blocked]);
  });
});
