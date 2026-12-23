import type { DetachedTabTarget } from "@solir/native-spec";
import {
  activeTerminal,
  parseReviewTarget,
  type WorkspaceTabDescriptor,
  selectedFile,
  type StaveObjectGraph,
} from "@solir/stave";

async function bindResource(graph: StaveObjectGraph, target: DetachedTabTarget): Promise<boolean> {
  const { kind, targetId, projectId } = target;
  const { dispatch } = graph.dispatcher;
  if (kind === "terminal" && targetId) return bindTerminal(graph, target, targetId);
  if (kind === "files" && targetId) {
    await dispatch({ kind: "project.readFile", projectId, path: targetId });
    const doc = selectedFile(graph.getState());
    return doc.path === targetId && !doc.error;
  }
  return kind === "files" || kind === "diff" || (kind === "browser" && Boolean(targetId));
}

export async function bindDetachedTarget(
  graph: StaveObjectGraph,
  target: DetachedTabTarget | null
): Promise<WorkspaceTabDescriptor | undefined> {
  if (!target) return undefined;
  const { sessionId, projectId } = target;
  const session = graph.getState().sessions.find((item) => item.id === sessionId);
  if (!session || session.archived || session.projectId !== projectId) return undefined;
  await graph.dispatcher.dispatch({ kind: "session.select", sessionId });
  if (graph.getState().activeSessionId !== sessionId) return;
  return bindTab(graph, target);
}
async function bindTab(
  graph: StaveObjectGraph,
  target: DetachedTabTarget
): Promise<WorkspaceTabDescriptor | undefined> {
  const { sessionId, projectId, tabId, kind, title, targetId } = target;
  const saved = parseReviewTarget(targetId, kind);
  if (saved === null) return;
  if (saved) {
    const tab = { ...saved, id: tabId, kind, title, order: 0, sessionId, projectId };
    await graph.dispatcher.dispatch({ kind: "workspaceTab.upsert", tab, activate: true });
    return graph.getState().workspaceTabs.find((item) => item.id === tabId);
  }
  if (!(await bindResource(graph, target))) return undefined;
  if (graph.getState().activeSessionId !== sessionId) return undefined;
  const tab = { id: tabId, kind, title, order: 0, sessionId, projectId, targetId };
  if (kind !== "diff" && targetId) return tab;
  await graph.dispatcher.dispatch({ kind: "workspaceTab.upsert", tab, activate: true });
  return tab;
}

async function bindTerminal(
  graph: StaveObjectGraph,
  { projectId, sessionId }: DetachedTabTarget,
  targetId: string
) {
  await graph.dispatcher.dispatch({ kind: "pty.list", projectId });
  const state = graph.getState();
  if (state.activeSessionId !== sessionId || state.ptyConnection !== "ready") return false;
  await graph.dispatcher.dispatch({ kind: "pty.select", sessionId: targetId });
  const selected = activeTerminal(graph.getState());
  return selected?.sessionId === targetId && selected.running;
}
