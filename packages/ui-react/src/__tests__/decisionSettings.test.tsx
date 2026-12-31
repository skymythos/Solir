import { afterEach, beforeEach, it, expect, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThreadPullRequestPhase, turnStatus } from "@solir/protocol";
import { DecisionSettings } from "../components/settings/maas/DecisionSettings";

const provider = {
  id: "jev",
  name: "Jev",
  baseUrl: "https://api.typesafe.ai/v1",
  enabled: true,
  hasApiKey: true,
};
const request = {
  url: "https://github.com/org/team/pull/3",
  headSha: "bec099",
  runId: "run",
  phase: ThreadPullRequestPhase.UNSPECIFIED,
  repairOpen: true,
};
const thread = {
  id: "worker",
  parentSessionId: "root",
  projectId: "p",
  workspaceId: "root",
  worktreeMode: "linked",
  boundPrUrls: [request.url],
  threadPullRequests: [request],
  latestRun: { runId: "run", sessionId: "worker", status: turnStatus.done },
};
const shadow = { scenario: "routing", mode: "shadow", model: "jev-latest", providerId: "jev" };
function initial() {
  return {
    maasBusyAction: null,
    projects: [
      { id: "p", name: "Local" },
      { id: "other", name: "Remote", executionEnv: "remote" },
    ],
    sessions: [
      { id: "root", projectId: "p", worktreeMode: "worktree", worktreePath: "/copy" },
      { ...thread },
    ],
    streamingBySession: {},
    configuredSecrets: {} as Record<string, boolean>,
    maas: {
      providers: [
        provider,
        {
          ...provider,
          name: "Google",
          id: "google",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        },
        {
          ...provider,
          id: "unsafe",
          name: "Untrusted",
          baseUrl: "https://api.typesafe.ai.example",
        },
      ],
      decisionRevision: 3,
      decisionPolicies: [{ projectId: "", routes: [shadow] }],
      decisionStats: [{ ...shadow, projectId: "", matches: 2 }],
    },
  };
}
let state = initial();
const dispatch = vi.fn();
vi.mock("../primitives/StaveContext", () => ({
  useSlice: (read: (s: typeof state) => unknown) => read(state),
  useStaveGraph: () => ({ dispatcher: { dispatch }, getState: () => state }),
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
beforeEach(() => {
  state = initial();
  dispatch.mockReset();
});
afterEach(cleanup);
const control = (id: string) => screen.getByTestId("decision-" + id);
const click = (id: string) => fireEvent.click(control(id));
const change = (id: string, value: string) => fireEvent.change(control(id), { target: { value } });
function open() {
  const view = render(<DecisionSettings />);
  expect(screen.queryByTestId("decision-scope")).toBeNull();
  click("toggle");
  return view;
}
it("keeps Jev shadow draft local through refresh and requires cancellation after a revision change", () => {
  const view = open();
  expect(control("stats").textContent).toContain("decision.stats");
  expect(screen.queryByText("Untrusted")).toBeNull();
  expect(screen.queryByText("Remote")).toBeNull();
  click("jev");
  expect(dispatch).not.toHaveBeenCalled();
  expect(control("mode-pr_review")).toHaveProperty("value", "shadow");
  click("refresh");
  expect(dispatch).toHaveBeenCalledWith({ kind: "maas.refreshDecisions" });
  state.maas.decisionRevision++;
  view.rerender(<DecisionSettings />);
  expect(control("save")).toHaveProperty("disabled", true);
  expect(screen.getByRole("alert").textContent).toContain("decision.stale");
  click("cancel");
  expect(control("mode-pr_review")).toHaveProperty("value", "off");
});

it("saves just the two shadow routes and no repair; can pin a supported Jev version", async () => {
  open();
  click("jev");
  change("model-routing", "jev-something");
  expect(control("save")).toHaveProperty("disabled", true);
  change("model-routing", "jev-1.2.0");
  dispatch.mockImplementation(({ routes }) => {
    state.maas.decisionRevision++;
    state.maas.decisionPolicies = [{ projectId: "", routes }];
  });
  click("save");
  expect(dispatch).toHaveBeenCalledWith({
    kind: "maas.setDecisionPolicy",
    projectId: "",
    expectedRevision: 3,
    routes: expect.arrayContaining([
      { ...shadow, model: "jev-1.2.0" },
      { ...shadow, scenario: "pr_review" },
    ]),
    repair: undefined,
  });
  expect(dispatch.mock.calls[0]?.[0].routes).toHaveLength(2);
  await waitFor(() => expect(screen.queryByTestId("decision-cancel")).toBeNull());
});

it("distinguishes an off override from inheritance, scopes model changes, and preserves a rejected draft", async () => {
  open();
  change("scope", "p");
  expect(control("mode-routing")).toHaveProperty("value", "inherit");
  change("mode-routing", "off");
  change("mode-model_selection", "active");
  change("provider-model_selection", "google");
  change("model-model_selection", "gemini-decision-1");
  click("save");
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p",
      routes: [
        { scenario: "routing", mode: "off", model: "", providerId: "" },
        {
          scenario: "model_selection",
          mode: "active",
          model: "gemini-decision-1",
          providerId: "google",
        },
      ],
    })
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(control("model-model_selection")).toHaveProperty("value", "gemini-decision-1");
});

it("limits repair to the exact watched head on a linked worktree, and disarms on changes", async () => {
  const view = open();
  change("scope", "p");
  change("mode-pr_review", "shadow");
  expect(screen.queryByTestId("decision-repair")).toBeNull();
  change("mode-pr_review", "active");
  const option = control("repair").querySelectorAll("option")[1]!;
  change("repair", option.value);
  click("save");
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      repair: { sessionId: "worker", url: request.url, headSha: request.headSha },
    })
  );
  await screen.findByRole("alert");
  state.sessions[1] = { ...thread, threadPullRequests: [{ ...request, headSha: "changed" }] };
  view.rerender(<DecisionSettings />);
  expect(control("save")).toHaveProperty("disabled", true);
});

it("keeps the draft when a different writer advanced the same revision", async () => {
  open();
  click("jev");
  dispatch.mockImplementation(() => {
    state.maas.decisionRevision++;
  });
  click("save");
  expect((await screen.findByRole("alert")).textContent).toContain("decision.stale");
  expect(control("mode-pr_review")).toHaveProperty("value", "shadow");
  expect(control("save")).toHaveProperty("disabled", true);
});
