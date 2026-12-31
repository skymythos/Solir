import { describe, it, expect } from "vite-plus/test";
import { toBlockStructuralDescriptor, type ProjectThread } from "@solir/stave";
import { threadListRows } from "../components/ui/useProjectActivity";
import { threadAnchors } from "../components/conversation/useProjectThreads";
import { buildConversationDisplayNodes } from "../lib/turnActivityModel";

const linked = (id: string, content: string) =>
  ({ id, sessionId: "main", role: "assistant", kind: "text", createdAt: "", content }) as const;

function message(id: string, turnId: string) {
  return toBlockStructuralDescriptor({
    id,
    sessionId: "main",
    meta: { turnId, phase: "final_answer" },
    role: "assistant",
    kind: "text",
    content: id,
    createdAt: "2026-12-25T00:00:00Z",
  });
}
function row(id: string, requestRunId: string): ProjectThread {
  return { id, requestRunId, title: id, status: "pending" };
}

describe("Project cards", () => {
  it("anchors each batch once to the last visible message of its own turn, never to a later turn", () => {
    const rows = [row("a", "one"), row("b", "one"), row("c", "two"), row("offscreen", "old")];
    const blocks = [message("intro", "one"), message("answer", "one"), message("other", "two")];
    const nodes = buildConversationDisplayNodes(blocks, "STEPS_PROSE", true, {});
    const cards = threadAnchors(rows, blocks, nodes);
    expect([...cards.keys()]).toEqual(["answer", "other"]);
    expect(cards.get("answer")).toEqual(rows.slice(0, 2));
    expect(cards.get("other")).toEqual([rows[2]]);
  });
  it("keeps the latest assignment in the thread list without losing the original conversation cards", () => {
    const child = {
      id: "worker",
      title: "History",
      cli: "codex",
      epoch: 1,
      lastSeq: 1,
      eventCount: 1,
      pendingApproval: false,
      updatedAt: "",
      permissionMode: "standard",
    } as const;
    const activity = {
      id: "worker",
      parentSessionId: "main",
      childSessionId: child.id,
      toolId: "codex",
      role: "Docs",
      model: "",
      runId: "check",
      status: "running",
      updatedAt: "",
      summary: "",
    } as const;
    const running = { ...row("worker", "one"), child, activity, status: "running" } as const;
    const history = { ...row("early", "other"), status: "completed", child } as const;
    const blocks = [message("earlier", "other"), message("request", "one")];
    const nodes = buildConversationDisplayNodes(blocks, "STEPS_PROSE", true, {});
    const live = threadAnchors([running, history], blocks, nodes);
    expect(live.get("request")).toEqual([running]);
    expect(live.get("earlier")).toEqual([history]);
    const reused = {
      ...running,
      activity: { ...activity, requestRunIds: ["other", "one", "one"] },
    };
    const multi = threadAnchors([reused], blocks, nodes);
    expect(multi.get("earlier")).toMatchObject([
      { id: child.id, requestRunId: "other", status: "continued" },
    ]);
    expect(multi.get("request")).toEqual([reused]);
    const legacy = { ...running, requestRunId: "" };
    const fallback = threadAnchors([legacy], blocks, nodes, {
      earlier: linked("earlier", "[Docs](solir://thread/worker)"),
      request: linked(
        "request",
        "[Docs](solir://thread/worker) [Follow-up](solir://thread/worker#answer)"
      ),
    });
    expect(fallback.get("earlier")).toMatchObject([{ status: "continued" }]);
    expect(fallback.get("request")).toEqual([legacy]);
    expect(
      threadAnchors([legacy], blocks, nodes, {
        request: linked("request", "[Other](solir://thread/unknown)"),
      }).size
    ).toBe(0);
    const complete = {
      ...running,
      status: "completed",
      activity: { ...activity, status: "completed" },
    } as const;
    expect(threadAnchors([complete], blocks, nodes).get("request")).toEqual([complete]);
    const first = { ...row("a", "one"), child };
    const untouched = row("b", "one");
    const next = { ...row("c", "two"), child };
    const rows = [first, untouched, next];
    expect(threadListRows(rows)).toEqual([next, untouched]);
    expect(rows).toEqual([first, untouched, next]);
  });
});
