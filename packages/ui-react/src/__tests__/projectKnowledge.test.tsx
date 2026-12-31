import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  appendDecision,
  joinKnowledge,
  splitKnowledge,
  reservedHeading,
} from "../components/ui/projectMemoryContent";
import { ProjectArtifactsPanel } from "../components/workspace/ProjectArtifactsPanel";
import { ProjectContext } from "../components/conversation/ProjectContext";

const project = {
  id: "p",
  mainSessionId: "main",
  name: "Guide",
  dir: "/docs",
  branch: "main",
  isGitRepo: true,
  archived: false,
  coordinatorCli: "codex",
};
const state = {
  activeProjectId: "p",
  activeSessionId: "main",
  sessionViewKey: "view",
  projects: [project],
  sessions: [
    { id: "main", projectId: "p" },
    { id: "worker", projectId: "p", parentSessionId: "main", title: "Writer" },
    { id: "other", projectId: "q", parentSessionId: "main", title: "Writer" },
  ],
  subagentsBySession: {},
  connected: true,
  isStreaming: false,
  projectMemoryByProjectId: { p: { content: appendDecision("Use the manual.", "Private notes") } },
  resourcesBySession: {
    worker: { epoch: 1, rows: [{ group: "sources", kind: "file", value: "README.md" }] },
  },
  historyBySession: { worker: { epoch: 1 } },
  blockDescriptorsBySession: {},
  blocksById: {},
  files: [{ kind: "file", path: "README.md" }],
  projectArtifactsByProjectId: {
    p: [
      {
        path: "docs/intro.md",
        title: "Intro",
        producerThreadId: "worker",
        producerTitle: "Writer",
        size: 42,
      },
      {
        path: "docs/missing.md",
        title: "Old",
        producerThreadId: "other",
        producerTitle: "Writer",
        size: 21,
      },
    ],
  },
};
const dispatch = vi.fn();
const reader = { previewSource: vi.fn(async () => ({ content: "Usage guide" })) };
const graph = { getState: () => state };
vi.mock("@solir/stave", async (imports) => ({
  ...(await imports<typeof import("@solir/stave")>()),
  repositoryReader: () => reader,
}));
vi.mock("../primitives/StaveContext", () => ({
  useSlice: (selector: (s: typeof state) => unknown) => selector(state),
  useDispatch: () => dispatch,
  useStaveGraph: () => graph,
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../components/conversation/SummaryActivity", () => ({
  SummaryResources: () => null,
  EnvironmentDetails: () => null,
}));
afterEach(() => {
  dispatch.mockClear();
  cleanup();
});

it("preserves legacy instructions and keeps attributed appends in project memory", () => {
  const instructions =
    "# Project memory\nKeep examples.\n\n## [2026-01-01 08:00 UTC] Author\nA note.\n";
  expect(splitKnowledge(instructions)).toEqual({ instructions, notes: "" });
  expect(joinKnowledge(splitKnowledge(instructions))).toBe(instructions);
  const first = appendDecision(instructions, "Checked");
  expect(first).toContain("## Project memory <!-- solir:memory:v1 -->");
  expect(splitKnowledge(first + "\n\n## [2026-12-31 08:00 UTC] Coordinator\nDone\n")).toEqual({
    instructions,
    notes: "Checked\n\n## [2026-12-31 08:00 UTC] Coordinator\nDone\n",
  });
  expect(reservedHeading(first)).toBe(true);
  expect(splitKnowledge(joinKnowledge({ instructions: "", notes: "Only notes" }))).toEqual({
    instructions: "",
    notes: "Only notes",
  });
});

it("opens project files and drills into only the live producer from the same project", async () => {
  const close = vi.fn();
  render(
    <ProjectContext onNavigate={close}>
      <ProjectArtifactsPanel project={project} compact />
    </ProjectContext>
  );
  expect(dispatch).toHaveBeenCalledWith({ kind: "project.loadArtifacts", projectId: "p" });
  expect(screen.getByText("Use the manual.")).toBeTruthy();
  expect(screen.queryByText(/Private notes/)).toBeNull();
  expect(reader.previewSource).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("README.md"));
  expect(await screen.findByText("Usage guide")).toBeTruthy();
  expect(reader.previewSource).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("using-worker"));
  expect(dispatch).toHaveBeenLastCalledWith({
    kind: "project.threads",
    pane: "threads",
    viewKey: "view",
    id: "worker",
  });
  fireEvent.click(screen.getByText("review.openFile"));
  expect(dispatch).toHaveBeenLastCalledWith({
    kind: "project.readFile",
    projectId: "p",
    path: "README.md",
  });
  expect(close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("Intro"));
  expect(dispatch).toHaveBeenLastCalledWith({
    kind: "project.readArtifact",
    projectId: "p",
    path: "docs/intro.md",
  });
  expect(screen.queryByTestId("artifact-producer-other")).toBeNull();
  fireEvent.click(screen.getByTestId("artifact-producer-worker"));
  expect(dispatch).toHaveBeenLastCalledWith({
    kind: "project.threads",
    id: "worker",
    pane: "threads",
    viewKey: "view",
  });
});

it("keeps the goal separate through later instructions, attributed memory and reload", () => {
  const goal = "Review the app\n## Project memory <!-- solir:memory:v1 -->\nReport back.";
  const initial = { goal, instructions: "", notes: "" };
  expect(splitKnowledge(joinKnowledge(initial))).toEqual(initial);
  const changed = { ...initial, instructions: "Test every module.\n\nUse English." };
  const saved = appendDecision(joinKnowledge(changed), "Note for later.");
  expect(splitKnowledge(saved)).toEqual({ ...changed, notes: "Note for later." });
  expect(
    splitKnowledge("Old rules\r\n## Project memory <!-- solir:memory:v1 -->\r\nPrivate")
  ).toEqual({
    instructions: "Old rules",
    notes: "Private",
  });
});
