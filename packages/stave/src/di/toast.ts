import type { StaveScheduler } from "../scheduler";
import type { StaveStoreApi } from "../state/types";
export function createToastActions(scheduler: StaveScheduler, store: StaveStoreApi) {
  let timer: { cancel(): void } | null = null;
  const clearToastTimer = () => {
    timer?.cancel();
    timer = null;
  };
  const showToast = (message: string) => {
    clearToastTimer();
    store.setState({ toastMessage: message });
    timer = scheduler.schedule("toastDismissal", () => store.setState({ toastMessage: null }));
  };
  return { showToast, clearToastTimer };
}
