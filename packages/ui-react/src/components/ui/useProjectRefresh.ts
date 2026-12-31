import { useCallback } from "react";
import {
  automaticRevision,
  projectModePending,
  localProjectMain,
  type StaveState,
} from "@solir/stave";
import { useSlice, useStaveGraph } from "../../primitives/StaveContext";

function activeDispatches(state: StaveState) {
  const tasks = state.subagentsBySession[state.activeSessionId];
  if (!tasks) return 0;
  let active = 0;
  for (const task of tasks) {
    if (task.status === "running" || task.status === "waiting_approval" || task.needsInspection)
      active += 1;
  }
  return active;
}

export function useProjectRefresh(
  kind: "projectConfig.get" | "project.coordinationRefresh",
  visible: boolean
) {
  const graph = useStaveGraph();
  const projectId = useSlice((s) => localProjectMain(s)?.projectId);
  const connected = useSlice((s) => s.connected);
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node || !projectId || !connected || !visible) return;
      const win = node.ownerDocument.defaultView;
      const refresh = () => void graph.dispatcher.dispatch({ kind, projectId });
      refresh();
      win?.addEventListener("focus", refresh);
      if (kind === "projectConfig.get") return () => win?.removeEventListener("focus", refresh);
      let occupied = activeDispatches(graph.getState());
      const unsubscribe = graph.subscribe(() => {
        const count = activeDispatches(graph.getState());
        if (count === occupied) return;
        occupied = count;
        refresh();
      });
      return () => {
        unsubscribe();
        win?.removeEventListener("focus", refresh);
      };
    },
    [connected, graph, projectId, visible, kind]
  );
}

export function useCoordinationRefresh(visible: boolean) {
  return useProjectRefresh("project.coordinationRefresh", visible);
}

function useBatchScript() {
  const projectId = useSlice((s) => s.activeProjectId);
  const coordinate = useSlice((s) => s.composerMode === "coordinate" && !s.isStreaming);
  const config = useSlice((s) => s.projectConfig);
  if (!coordinate || !projectId || config?.projectId !== projectId) return;
  const script = config.namedScripts.find((s) => s.name === "verify");
  if (!script || (script.trusted && !config.requireQualityGate)) return;
  if (!/^[ -~]{1,140}$/.test(script.command)) return;
  if (config.requireQualityGate) return { ...script, notice: "thread.verifyNativeOnSend" as const };
  return { ...script, notice: "thread.verifyOnSend" as const };
}

export function useBatchConsent() {
  const batchScript = useBatchScript();
  const coordinationRevision = useSlice(automaticRevision);
  const pending = useSlice(projectModePending);
  const automatic = useSlice((s) => s.composerMode === "coordinate" && !!localProjectMain(s));
  const blocked = pending || (automatic && !coordinationRevision);
  return { batchScript, coordinationRevision, blocked };
}
