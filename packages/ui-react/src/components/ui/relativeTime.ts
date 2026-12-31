import { minutes as minuteUnits } from "../../lib/units";
import { useCallback, useSyncExternalStore } from "react";
import { useStaveGraph } from "../../primitives/StaveContext";
import type { useI18n } from "../../i18n";

export function elapsedLabel(minutes: number, t: ReturnType<typeof useI18n>["t"]) {
  if (minutes < 1) return t("sidebar.now");
  if (minutes < minuteUnits.hour) return t("sidebar.minutes", { value: minutes });
  if (minutes < minuteUnits.day)
    return t("sidebar.hours", { value: Math.floor(minutes / minuteUnits.hour) });
  if (minutes < minuteUnits.week)
    return t("sidebar.days", { value: Math.floor(minutes / minuteUnits.day) });
  return t("sidebar.weeks", { value: Math.floor(minutes / 10080) });
}

const minuteMs = 60_000;
function readMinute() {
  return Math.floor(Date.now() / minuteMs);
}

export function useCurrentMinute() {
  const { scheduler } = useStaveGraph();
  const subscribe = useCallback(
    (notify: () => void) => scheduler.watchClock("minute", notify),
    [scheduler]
  );
  return useSyncExternalStore(subscribe, readMinute, readMinute);
}
