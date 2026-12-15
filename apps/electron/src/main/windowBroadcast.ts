export interface BroadcastTargetWindow {
  isDestroyed(): boolean;
  readonly webContents: {
    send(channel: string, payload: unknown): void;
  };
}

export function collectLiveWindows<T extends BroadcastTargetWindow>(
  getMainWindow: () => T | null,
  getDetachedWindows: () => readonly T[]
): T[] {
  const seen = new Set<T>();
  const targets: T[] = [];
  const main = getMainWindow();
  if (main !== null && !main.isDestroyed()) {
    seen.add(main);
    targets.push(main);
  }
  for (const win of getDetachedWindows()) {
    if (!win.isDestroyed() && !seen.has(win)) {
      seen.add(win);
      targets.push(win);
    }
  }
  return targets;
}

export function broadcastToWindows<T extends BroadcastTargetWindow>(
  targets: readonly T[],
  channel: string,
  payload: unknown
): number {
  let sent = 0;
  for (const win of targets) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
      sent += 1;
    }
  }
  return sent;
}
