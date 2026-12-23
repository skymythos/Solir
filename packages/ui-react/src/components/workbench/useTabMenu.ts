import { useCallback } from "react";
import { useDispatch, useStaveGraph } from "../../primitives/StaveContext";

function preserveFocus(event: Event) {
  const active = document.activeElement;
  if (!active || active === document.body) return;
  if (event.target instanceof Element && event.target.contains(active)) return;
  event.preventDefault();
}

export function useTabMenu() {
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || graph.getState().workbenchTab !== "browser") return;
      const owner = globalThis.crypto.randomUUID();
      void dispatch({ kind: "browser.setModalVisible", owner, visible: true });
      return () => void dispatch({ kind: "browser.setModalVisible", owner, visible: false });
    },
    [dispatch, graph]
  );
  return { ref, onCloseAutoFocus: preserveFocus };
}
