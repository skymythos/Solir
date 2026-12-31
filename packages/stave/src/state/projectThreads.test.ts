import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  ProjectSchema,
  SessionSchema,
  SyncTopic,
  SyncDeltaOp,
  SyncDeltaSchema,
  toBinary,
} from "@solir/protocol";
import { projectSettings } from "../testSupport/projectSettings";
import { setup } from "../testSupport/continuity";
import { localProjectMain } from "../types/threadPanel";

const project = {
  id: "new-project",
  dir: "/repo/new-project",
  name: "New project",
  mainSessionId: "new-main",
  coordinatorTool: "codex",
  isGitRepo: true,
};

describe("Opening a local project", () => {
  it.each(["project", "session"])("waits for both records when %s arrives first", async (first) => {
    const { graph, dispatch, emit, state } = await setup(
      {
        [ClefOp.PROJECT_CREATE]: () => toBinary(ProjectSchema, create(ProjectSchema, project)),
        [ClefOp.COORDINATION_SETTINGS]: () => projectSettings(project.id, "policy-1"),
      },
      true
    );
    onTestFinished(() => graph.dispose());
    const publish = () =>
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.UNSPECIFIED,
          op: SyncDeltaOp.SESSION_UPDATED,
          sessionId: project.mainSessionId,
          payload: toBinary(
            SessionSchema,
            create(SessionSchema, {
              id: project.mainSessionId,
              projectId: project.id,
              title: project.name,
              toolId: "codex",
              epoch: 1n,
            })
          ),
        })
      );
    if (first === "session") publish();
    await dispatch({
      kind: "project.create",
      name: project.name,
      dir: project.dir,
      coordinatorCli: project.coordinatorTool,
    });
    if (first === "project") publish();
    expect(localProjectMain(state())?.id).toBe(project.mainSessionId);
    expect(state().composerMode).toBe("workspace");
    expect(state().summaryOpen).toBe(true);
    await dispatch({ kind: "project.coordinationRefresh", projectId: project.id });
    expect(state().composerMode).toBe("workspace");
    await dispatch({ kind: "composer.setMode", mode: "read" });
    await dispatch({ kind: "ui.toggleSummary", open: false });
    publish();
    await dispatch({ kind: "project.coordinationRefresh", projectId: project.id });
    expect(state().composerMode).toBe("read");
    expect(state().summaryOpen).toBe(false);
    await dispatch({ kind: "composer.seedDraft", text: "Keep this draft" });
    await dispatch({ kind: "workspaceTab.new" });
    const tab = state().activeWorkspaceTabId;
    await dispatch({ kind: "workspace.setLayoutMode", mode: "full" });
    expect(state().workspaceLayoutMode).toBe("full");
    await dispatch({ kind: "project.select", projectId: project.id });
    expect(state()).toMatchObject({
      activeSessionId: project.mainSessionId,
      workspaceLayoutMode: "chat",
      activeWorkspaceTabId: tab,
      summaryOpen: true,
      projectThreads: { pane: "threads", selectedId: "" },
      composerMode: "read",
      composerDraft: "Keep this draft",
    });
  });
});
