export interface ScheduledHandle {
  cancel(): void;
}

const maximumTimerDelay = 2_147_483_647;

export function scheduleOnce(delayMs: number, fn: () => void): ScheduledHandle {
  const id = globalThis.setTimeout(fn, delayMs);
  return { cancel: () => globalThis.clearTimeout(id) };
}

export function onExpiry(expiresAt: number, notify: () => void): ScheduledHandle {
  if (!Number.isFinite(expiresAt)) throw new RangeError("Invalid expiry time");
  let timer: ScheduledHandle;
  const arm = () => {
    const remaining = expiresAt - Date.now();
    timer = scheduleOnce(Math.max(0, Math.min(maximumTimerDelay, remaining)), () => {
      if (Date.now() < expiresAt) return arm();
      notify();
    });
  };
  arm();
  return { cancel: () => timer.cancel() };
}
