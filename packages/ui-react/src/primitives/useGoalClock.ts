import { useCallback, useSyncExternalStore } from "react";
import { useStaveGraph } from "./StaveContext";

const secondMs = 1000;
function epochSeconds() {
  return Math.floor(Date.now() / secondMs);
}

export function useGoalClock(active: boolean) {
  const { scheduler } = useStaveGraph();
  const subscribe = useCallback(
    (refresh: () => void) => {
      if (!active) return () => {};
      return scheduler.watchClock("second", refresh);
    },
    [active, scheduler]
  );
  return useSyncExternalStore(subscribe, epochSeconds, () => 0);
}
