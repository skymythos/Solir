import { describe, expect, it } from "vite-plus/test";
import { ClefOp, GitStatusResponseSchema, create } from "@solir/protocol";
import { inspectSend } from "./controllers/sendReview";
import type { ControllerContext } from "./controllers/types";
import { createInitialState } from "./state/store";
import { parseNonEmptyTrimmed } from "./types/values";
import type { StaveState } from "./state/types";

function mustNonEmpty(raw: string) {
  const parsed = parseNonEmptyTrimmed(raw);
  if (!parsed) throw new Error(`Expected non-empty value for ${raw}`);
  return parsed;
}

function createSendReviewContext(baselineRevision: string, isGitRepo: boolean): ControllerContext {
  const clef = {
    call: async ({ op }: { op: number }) => {
      if (op !== ClefOp.GIT_STATUS) throw new Error(`Unexpected op ${op}`);
      return create(GitStatusResponseSchema, {
        isGitRepo,
        branch: "lattice-hub",
        headSha: "",
        baselineRevision,
        files: [],
      });
    },
  };
  return {
    clef,
    i18n: { t: (key: string) => key },
  } as unknown as ControllerContext;
}

function createWriteState(isGitRepo: boolean): StaveState {
  const base = createInitialState({
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: true,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  });
  return {
    ...base,
    activeProjectId: "proj-sparse",
    activeSessionId: "sess-child",
    composerMode: "write",
    projects: [
      {
        id: "proj-sparse",
        name: "lattice-hub",
        dir: "/workspace/lattice-hub",
        branch: "",
        coordinatorCli: "codex",
        isGitRepo,
        archived: false,
        mainSessionId: "sess-main",
      },
    ],
    sessions: [
      {
        id: "sess-child",
        title: "Write AGENTS.md",
        projectId: "proj-sparse",
        parentSessionId: "sess-main",
        cli: "codex",
        permissionMode: "standard",
        epoch: 1,
        lastSeq: 0,
        eventCount: 0,
        pendingApproval: false,
        updatedAt: "",
        worktreePath: "",
        worktreeMode: "",
        branch: "",
      },
    ],
  };
}

describe("inspectSend non-Git sparse baseline", () => {
  it("accepts a non-Git workspace baseline with a non-empty baselineRevision", async () => {
    const ctx = createSendReviewContext("rev-sparse-123", false);
    const state = createWriteState(false);
    const review = await inspectSend(ctx, state, {
      kind: "chat.send",
      sessionId: mustNonEmpty("sess-child"),
      cli: mustNonEmpty("codex"),
      prompt: mustNonEmpty("Generate AGENTS.md"),
      idempotencyKey: mustNonEmpty("key-sparse-1"),
    });
    expect(review).not.toBeNull();
    expect(review?.baselineRevision).toBe("rev-sparse-123");
    expect(review?.baseline?.isGitRepo).toBe(false);
  });

  it("rejects an empty baselineRevision even when the baseline is non-Git", async () => {
    const ctx = createSendReviewContext("", false);
    const state = createWriteState(false);
    const pending = inspectSend(ctx, state, {
      kind: "chat.send",
      sessionId: mustNonEmpty("sess-child"),
      cli: mustNonEmpty("codex"),
      prompt: mustNonEmpty("Generate AGENTS.md"),
      idempotencyKey: mustNonEmpty("key-sparse-2"),
    });
    await expect(pending).rejects.toThrow("Invalid workspace baseline");
  });
});
