import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  CoordinationSettingsResponseSchema,
  TurnEventSchema,
  create,
  type SessionSummary,
  type SubagentActivityItem,
} from "@solir/protocol";
import {
  deriveSessionOverview,
  projectEvidence,
  projectThreads,
  sidebarDelivery,
  verificationCurrent,
} from "@solir/stave";
import { ThreadCards } from "../components/conversation/ThreadCards";
import { VerifiedChangeBar } from "../components/VerifiedChangeBar";
import { buildEnrichedThreads } from "../lib/threadOverviewModel";

const dispatch = vi.fn();
const graph = { getState: () => state, dispatcher: { dispatch }, subscribe: () => vi.fn() };
vi.mock("../primitives/StaveContext", () => ({
  useDispatch: () => dispatch,
  useStaveGraph: () => graph,
  useSlice: (read: (s: typeof state) => unknown) => read(state),
}));
vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string, args?: { count?: number }) => key + (args?.count ?? "") }),
}));

const projectId = "p";
const change = {
  verificationRunId: "review",
  verifyScriptSha256: "script",
  check: "verify",
  branch: "tested",
  targetBranch: "main",
  targetHead: "original",
  commit: "abcde12345",
  files: ["main.go"],
  sources: [
    {
      threadId: "task",
      runId: "repair",
      baselineRevision: "base",
      patchSha256: "patch",
      reviewRevision: "snapshot",
    },
  ],
};
const main: SessionSummary = {
  id: "parent",
  projectId,
  title: "Main",
  cli: "codex",
  epoch: 1,
  lastSeq: 1,
  eventCount: 1,
  pendingApproval: false,
  updatedAt: "",
  permissionMode: "standard",
  verifiedChange: change,
};
const child: SessionSummary = {
  ...main,
  id: "task",
  title: "Repair",
  parentSessionId: main.id,
  verifiedChange: undefined,
  baselineRevision: "base",
  latestRun: create(TurnEventSchema, { runId: "repair", status: "done", sessionId: "task" }),
};
const activity: SubagentActivityItem = {
  id: child.id,
  parentSessionId: main.id,
  childSessionId: child.id,
  runId: "repair",
  role: "Task",
  model: "",
  toolId: "codex",
  summary: "",
  updatedAt: "",
  status: "completed",
  expectsChanges: true,
  changedFiles: ["main.go"],
};

function snapshot(items = [activity], session = child) {
  return {
    activeSessionId: main.id,
    activeProjectId: projectId,
    sessionViewKey: "current",
    sessions: [main, session],
    projects: [
      {
        id: projectId,
        name: "Project",
        dir: "/repo",
        branch: "main",
        mainSessionId: main.id,
        archived: false,
        coordinatorCli: "codex",
        isGitRepo: true,
      },
    ],
    projectConfig: {
      projectId,
      verifiedCommit: change.commit,
      verificationRunId: change.verificationRunId,
      configPath: "solir.yaml",
      found: true,
      namedScripts: [
        {
          name: "verify",
          contentSha256: "script",
          command: "test",
          phase: "scripts" as const,
          trusted: true,
        },
      ],
      setupScripts: [],
      archiveScripts: [],
      declaredPorts: [],
      defaultCli: "",
      defaultModel: "",
      defaultProfile: "",
    },
    composerReview: null,
    composerSending: false,
    isStreaming: false,
    clis: [],
    pendingReceipts: {},
    connected: true,
    streamingBySession: {},
    stopBySession: {},
    subagentsBySession: { [main.id]: items },
    projectThreads: { selectedStarts: new Array<string>(), choices: {} },
    coordinationSettings: create(CoordinationSettingsResponseSchema, {
      projectId,
      revision: "policy-1",
      effective: { starts: 3, suggestions: 4, concurrency: 3, repairs: 0 },
    }),
  };
}

let state = snapshot();

function proposal(id: string, targetSessionId = ""): SubagentActivityItem {
  return {
    ...activity,
    id,
    role: id,
    childSessionId: "",
    runId: "request",
    status: "pending",
    proposal: {
      requestRunId: "request",
      targetSessionId,
      epoch: 1,
      childRunId: "",
      effort: "",
      useWorktree: true,
    },
  };
}

function overview() {
  return buildEnrichedThreads({
    threads: [child],
    evidence: projectEvidence(main, state),
    telemetryMap: new Map(),
    approvalsById: {},
    streamingBySession: {},
  })[0];
}

function mergeButton() {
  return screen.getByRole("button", { name: "thread.merge" });
}

function selectedButton() {
  return screen.getByTestId("project-start-selected");
}

beforeEach(() => {
  state = snapshot();
  dispatch.mockClear();
});
afterEach(cleanup);

describe("Project delivery", () => {
  it("opens the child's current conversation from its running row without a second task description", () => {
    state = snapshot([
      {
        ...activity,
        status: "running",
        summary: "Long task description",
        requestRunIds: ["first", "second"],
      },
    ]);
    render(<ThreadCards rows={projectThreads(state)} />);
    expect(screen.getByText("threads.agentWorking")).toBeTruthy();
    expect(screen.queryByText("Long task description")).toBeNull();
    fireEvent.click(screen.getByTestId("project-task"));
    expect(dispatch).toHaveBeenCalledWith({
      kind: "project.threads",
      viewKey: "current",
      pane: "threads",
      id: child.id,
    });
  });
  it("withholds completion on every surface for an edit without a patch", () => {
    state = snapshot([
      {
        ...activity,
        status: "failed",
        changedFiles: [],
        emptyDelivery: true,
        deliveryError: "No file changes",
      },
    ]);
    const rows = projectThreads(state);
    render(<ThreadCards rows={rows} />);
    expect(screen.getByTestId("project-task").getAttribute("data-status")).toBe("no_changes");
    expect(overview()).toMatchObject({ column: "attention", status: "no_changes" });
    expect(sidebarDelivery(child, state)).toBe("no_changes");
    const summary = deriveSessionOverview({
      ...state,
      blockDescriptorsBySession: {},
      composerMountedMcps: [],
      mcpServers: [],
      threadsBySession: {},
    });
    expect(summary.threads[0]?.status).toBe("no_changes");
    expect(verificationCurrent(main, state)).toBe(false);
  });

  it("does not infer an empty delivery from a missing, conflicting or failed file read", () => {
    for (const evidence of [
      { changedFiles: [] },
      { needsInspection: true },
      { emptyDelivery: true },
    ]) {
      state = snapshot([{ ...activity, ...evidence }]);
      expect(overview()?.status).toBe("inspect");
      expect(sidebarDelivery(child, state)).toBe("inspect");
      expect(verificationCurrent(main, state)).toBe(false);
    }
    const unobserved = { ...child, worktreeMode: "worktree" };
    state = snapshot([], unobserved);
    expect(sidebarDelivery(unobserved, state)).toBe("inspect");
    expect(verificationCurrent(main, state)).toBe(false);
    state = snapshot([
      { ...activity, status: "failed", changedFiles: [], deliveryError: "Denied" },
    ]);
    expect(projectThreads(state)[0]?.status).toBe("failed");
  });

  it("leaves a finished read-only follow-up available while retaining ambiguous or editing work", () => {
    const current = { ...child, worktreeMode: "direct" };
    const old = { ...activity, runId: "old", expectsChanges: false, changedFiles: [] };
    state = snapshot([old], current);
    expect(projectThreads(state)[0]).toMatchObject({ status: "completed", activity: undefined });
    expect(sidebarDelivery(current, state)).toBe("completed");
    expect(verificationCurrent(main, state)).toBe(false);
    for (const record of [
      { ...old, expectsChanges: true },
      { ...old, needsInspection: true },
      { ...old, emptyDelivery: true },
      { ...old, changedFiles: ["file"] },
    ]) {
      state = snapshot([record], current);
      expect(projectThreads(state)[0]?.status).toBe("inspect");
      expect(sidebarDelivery(current, state)).toBe("inspect");
    }
    for (const unproven of [
      { ...current, worktreeMode: "worktree" },
      {
        ...current,
        latestRun: create(TurnEventSchema, { sessionId: "other", runId: "next", status: "done" }),
      },
    ]) {
      state = snapshot([old], unproven);
      expect(projectThreads(state)[0]?.status).toBe("inspect");
      expect(sidebarDelivery(unproven, state)).toBe("inspect");
    }
  });

  it("shows local proof only for the current source, disables merging stale evidence and keeps history", () => {
    expect(overview()?.status).toBe("verified");
    expect(projectThreads(state)[0]?.status).toBe("verified");
    const { rerender } = render(<VerifiedChangeBar />);
    expect(mergeButton().hasAttribute("disabled")).toBe(false);
    state = snapshot([activity], {
      ...child,
      latestRun: create(TurnEventSchema, { sessionId: child.id, runId: "next", status: "done" }),
    });
    rerender(<VerifiedChangeBar />);
    expect(mergeButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("tested")).toBeTruthy();
    expect(projectThreads(state)[0]?.status).toBe("inspect");
    expect(verificationCurrent(main, { ...snapshot(), projectConfig: null })).toBe(false);
    expect(
      verificationCurrent(main, {
        ...snapshot(),
        projectConfig: { ...state.projectConfig, namedScripts: [] },
      })
    ).toBe(false);
  });

  it("requires the fresh server receipt and sends the observed run even for a reused commit", async () => {
    const { rerender } = render(<VerifiedChangeBar />);
    await act(async () => {
      fireEvent.click(mergeButton());
    });
    expect(dispatch).toHaveBeenCalledWith({
      kind: "session.mergeVerified",
      sessionId: main.id,
      commit: change.commit,
      verificationRunId: change.verificationRunId,
    });
    for (const invalid of [
      { verifiedCommit: "" },
      { verifiedCommit: "other" },
      { verificationRunId: "prior" },
    ]) {
      state = snapshot();
      state.projectConfig = { ...state.projectConfig, ...invalid };
      rerender(<VerifiedChangeBar />);
      expect(verificationCurrent(main, state)).toBe(false);
      expect(mergeButton().hasAttribute("disabled")).toBe(true);
    }
    expect(
      verificationCurrent({ ...main, verifiedChange: { ...change, targetHead: "" } }, snapshot())
    ).toBe(false);
  });

  it("requires exact counts and identities for automated and manual verification", () => {
    const manual = { ...main, verifiedChange: { ...change, manualBranch: true } };
    const current = { ...child, parentSessionId: undefined };
    expect(verificationCurrent(manual, snapshot([], current))).toBe(true);
    expect(verificationCurrent(manual, state)).toBe(false);
    expect(
      verificationCurrent({ ...main, verifiedChange: { ...change, sources: [] } }, state)
    ).toBe(false);
    expect(
      verificationCurrent(
        { ...manual, verifiedChange: { ...change, manualBranch: true, sources: [] } },
        state
      )
    ).toBe(true);
    expect(
      verificationCurrent(main, snapshot([activity], { ...child, baselineRevision: "different" }))
    ).toBe(false);
    expect(verificationCurrent(main, snapshot([{ ...activity, runId: "" }]))).toBe(false);
    const foreign = create(TurnEventSchema, {
      runId: "repair",
      status: "done",
      sessionId: "other",
    });
    expect(verificationCurrent(main, snapshot([activity], { ...child, latestRun: foreign }))).toBe(
      false
    );
    expect(verificationCurrent(main, snapshot([{ ...activity, expectsChanges: false }]))).toBe(
      false
    );
    expect(verificationCurrent(main, snapshot([{ ...activity, needsInspection: true }]))).toBe(
      false
    );
  });

  it("preserves approval, pending stop, uncertainty and read-only outcomes", () => {
    const read = { ...activity, expectsChanges: false, changedFiles: [] };
    const plain = { ...main, verifiedChange: undefined };
    const view = { ...snapshot([read]), sessions: [plain, child] };
    expect(projectThreads(view)[0]?.status).toBe("completed");
    const stopping = { ...state, stopBySession: { task: "stopping" as const } };
    expect(projectThreads(stopping)[0]?.status).toBe("stopping");
    expect(
      projectThreads({ ...stopping, sessions: [main, { ...child, pendingApproval: true }] })[0]
        ?.status
    ).toBe("waiting_approval");
    expect(projectThreads({ ...state, stopBySession: { task: "recheck" } })[0]?.status).toBe(
      "inspect"
    );
    expect(projectThreads(snapshot([{ ...activity, status: "interrupted" }]))[0]?.status).toBe(
      "interrupted"
    );
  });

  it("offers the pair shortcut, keeps a blocked selection, and submits all chosen tasks under one revision", () => {
    const ids = ["inspect", "repair", "review"];
    state = snapshot(ids.slice(0, 2).map((id) => proposal(id)));
    const cards = () => <ThreadCards rows={projectThreads(state)} />;
    const { rerender } = render(cards());
    expect(screen.getByTestId("project-start-pair")).toBeTruthy();
    const [first] = screen.getAllByRole("checkbox");
    if (!first) throw new Error("Missing task selection");
    fireEvent.click(first);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "project.selectThread",
      viewKey: "current",
      id: ids[0],
      selected: true,
    });
    state = snapshot(ids.map((id) => proposal(id)));
    state.projectThreads.selectedStarts = ids;
    state.coordinationSettings.active = 1;
    rerender(cards());
    expect(selectedButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(3);
    state.coordinationSettings = { ...state.coordinationSettings, active: 0 };
    rerender(cards());
    fireEvent.click(selectedButton());
    expect(dispatch).toHaveBeenCalledWith({
      kind: "project.startThreads",
      ids,
      viewKey: "current",
      coordinationRevision: "policy-1",
    });
    expect(screen.getByText("threads.repairBudget0")).toBeTruthy();
  });
});
