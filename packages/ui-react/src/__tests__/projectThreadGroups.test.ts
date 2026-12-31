import type { ProjectThread } from "@solir/stave";
import { describe, expect, it } from "vite-plus/test";
import { groupProjectThreads, projectThreadGroup } from "../lib/projectThreadGroups";

function thread(status: ProjectThread["status"], title: string = status): ProjectThread {
  return { id: title, title, requestRunId: "main-turn", status };
}

describe("Project overview", () => {
  it("keeps missing edits, failures and approvals out of review and completed work", () => {
    const attention = [
      thread("failed"),
      thread("no_changes"),
      thread("waiting_approval"),
      thread("inspect"),
    ];
    const review = [thread("review"), thread("verified")];
    const working = [thread("running"), thread("stopping")];
    const suggested = [thread("pending")];
    const idle = [thread("interrupted"), thread("unavailable"), thread("idle")];
    const resolved = [thread("completed")];
    const rows = [...suggested, ...idle, ...review, ...attention, ...working, ...resolved];
    expect(groupProjectThreads(rows, "")).toEqual({
      review,
      waiting: attention,
      working,
      suggested,
      idle,
      resolved,
    });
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
