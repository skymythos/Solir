import { useSyncExternalStore } from "react";
function subscribeTime(refresh: () => void) {
  const handle = setInterval(refresh, 1000);
  return () => clearInterval(handle);
}
function epochSeconds() {
  return Math.floor(Date.now() / 1000);
}
function none() {
  return () => {};
}
export function useGoalClock(active: boolean) {
  let subscribe = none as (cb: () => void) => () => void;
  if (active) subscribe = subscribeTime;
  return useSyncExternalStore(subscribe, epochSeconds, () => 0);
}
