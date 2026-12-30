import { onExpiry, scheduleOnce, type ScheduledHandle } from "./clock";

export { onExpiry, type ScheduledHandle };

const delays = {
  workspaceRefresh: 160,
  toastDismissal: 3200,
  promptPrediction: 180,
  mentionSearch: 140,
  navigationStatus: 900,
  fileTreeFilter: 140,
  projectSearch: 180,
  conversationFind: 160,
  sessionHistorySearch: 180,
  dismissJump: 2400,
  processPoll: 5000,
  appHandshake: 5000,
  regexSearch: 650,
  tooltipOpen: 250,
} as const;

const completionNoticeDuration = 2400;
const clockPeriod = { second: 1000, minute: 60_000 } as const;

export class StaveScheduler {
  private readonly timers = new Set<ScheduledHandle>();

  schedule(action: keyof typeof delays, fn: () => void): ScheduledHandle {
    return this.track((run) => scheduleOnce(delays[action], run), fn);
  }

  completionNoticeUntil(completedAt: number) {
    return completedAt + completionNoticeDuration;
  }

  onExpiry(expiresAt: number, fn: () => void): ScheduledHandle {
    return this.track((run) => onExpiry(expiresAt, run), fn);
  }

  watchClock(unit: keyof typeof clockPeriod, notify: () => void): () => void {
    const period = clockPeriod[unit];
    const subscribe = (): ScheduledHandle =>
      this.track(
        (run) => scheduleOnce(period - (Date.now() % period), run),
        () => {
          timer = subscribe();
          notify();
        }
      );
    let timer = subscribe();
    return () => timer.cancel();
  }

  disposeAll(): void {
    for (const timer of this.timers) timer.cancel();
    this.timers.clear();
  }

  private track(start: (run: () => void) => ScheduledHandle, fn: () => void): ScheduledHandle {
    const timer = start(() => {
      if (this.timers.delete(timer)) fn();
    });
    this.timers.add(timer);
    return {
      cancel: () => {
        if (this.timers.delete(timer)) timer.cancel();
      },
    };
  }
}
