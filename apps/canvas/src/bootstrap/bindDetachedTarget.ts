import type { DetachedTabTarget } from "@solir/native-spec";
import { type WorkspaceTabDescriptor, selectedFile, type StaveObjectGraph } from "@solir/stave";

async function bindResource(graph: StaveObjectGraph, target: DetachedTabTarget): Promise<boolean> {
  const { kind, targetId, projectId } = target;
  const { dispatch } = graph.dispatcher;
  if (kind === "terminal" && targetId) return bindTerminal(graph, projectId, targetId);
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
  const { sessionId, projectId, tabId, kind, title, targetId } = target;
  const session = graph.getState().sessions.find((item) => item.id === sessionId);
  if (!session || session.archived || session.projectId !== projectId) return undefined;
  await graph.dispatcher.dispatch({ kind: "session.select", sessionId });
  if (!(await bindResource(graph, target))) return undefined;
  if (graph.getState().activeSessionId !== sessionId) return undefined;
  const tab = { id: tabId, kind, title, order: 0, sessionId, projectId, targetId };
  if (kind !== "diff" && targetId) return tab;
  await graph.dispatcher.dispatch({ kind: "workspaceTab.upsert", tab, activate: true });
  return tab;
}

async function bindTerminal(
  graph: StaveObjectGraph,
  projectId: string | undefined,
  targetId: string
) {
  await graph.dispatcher.dispatch({ kind: "pty.list", projectId });
  const pty = graph.getState().ptySessionsById[targetId];
  if (!pty?.running || pty.projectId !== (projectId ?? "")) return false;
  await graph.dispatcher.dispatch({ kind: "pty.select", sessionId: targetId });
  return true;
}
