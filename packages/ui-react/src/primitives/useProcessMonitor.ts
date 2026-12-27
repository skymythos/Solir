import type { ScheduledHandle } from "@solir/stave";
import { useCallback } from "react";
import { useSlice, useStaveGraph } from "./StaveContext";

export function useProcessMonitor(visible = true) {
  const graph = useStaveGraph();
  const sid = useSlice((s) => s.activeSessionId);
  const run = useSlice((s) => s.sessions.find((x) => x.id === sid)?.latestRun?.status);
  const enabled = useSlice(
    (s) =>
      s.connected &&
      s.sessions.some(
        (x) => x.id === sid && !x.archived && !x.sshHostId && x.executionEnv !== "remote"
      )
  );
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node || !sid || !enabled || !visible) return;
      const doc = node.ownerDocument;
      let timer: ScheduledHandle | undefined;
      const read = () => {
        timer?.cancel();
        const state = graph.getState();
        if (doc.hidden || state.activeSessionId !== sid) return;
        void graph.dispatcher.dispatch({
          kind: "session.processes",
          sessionId: sid,
          action: "list",
        });
        timer = graph.scheduler.schedule("processPoll", tick);
      };
      const tick = () => {
        const latest = graph.getState().processesBySession[sid];
        if (!latest?.snapshot?.processes.length && run !== "running") return;
        read();
      };
      read();
      doc.addEventListener("visibilitychange", read);
      return () => {
        timer?.cancel();
        doc.removeEventListener("visibilitychange", read);
      };
    },
    [enabled, graph, run, sid, visible]
  );
}
