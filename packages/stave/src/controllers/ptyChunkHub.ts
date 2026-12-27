const retainedExits = 128;

const REPLAY_BYTES = 64 * 1024;
type Listener = (bytes: Uint8Array) => void;

function newChannel() {
  return {
    listeners: new Set<Listener>(),
    replay: new Uint8Array(REPLAY_BYTES),
    size: 0,
    offset: 0,
  };
}

export class PtyChunkHub {
  private readonly exited = new Set<string>();

  constructor(private readonly onExit?: (id: string) => void) {}

  hasExited(id: string) {
    return this.exited.has(id);
  }

  private exit(id: string) {
    this.exited.add(id);
    this.onExit?.(id);
    if (this.exited.size <= retainedExits) return;
    const oldest = this.exited.values().next().value;
    if (oldest) this.exited.delete(oldest);
  }

  private readonly channels = new Map<string, ReturnType<typeof newChannel>>();

  private channel(sessionId: string) {
    const current = this.channels.get(sessionId);
    if (current) return current;
    const created = newChannel();
    this.channels.set(sessionId, created);
    return created;
  }

  push(sessionId: string, bytes: Uint8Array): void {
    if (!sessionId || this.hasExited(sessionId)) return;
    if (!bytes.length) return this.exit(sessionId);
    const channel = this.channel(sessionId);
    const tail = bytes.subarray(-REPLAY_BYTES);
    const first = Math.min(REPLAY_BYTES - channel.offset, tail.length);
    channel.replay.set(tail.subarray(0, first), channel.offset);
    channel.replay.set(tail.subarray(first));
    channel.offset = (channel.offset + tail.length) % REPLAY_BYTES;
    channel.size = Math.min(REPLAY_BYTES, channel.size + tail.length);
    for (const listener of channel.listeners) listener(bytes);
  }

  subscribe(sessionId: string, listener: Listener): () => void {
    const channel = this.channel(sessionId);
    const { replay, size, offset } = channel;
    if (size > offset) listener(replay.slice(offset));
    if (offset) listener(replay.slice(0, offset));
    channel.listeners.add(listener);
    return () => {
      channel.listeners.delete(listener);
      if (channel.size || channel.listeners.size || this.channels.get(sessionId) !== channel)
        return;
      this.channels.delete(sessionId);
    };
  }

  clearReplay(sessionId: string) {
    const channel = this.channels.get(sessionId);
    if (!channel) return;
    channel.replay.fill(0);
    channel.size = 0;
    channel.offset = 0;
  }

  clearSession(sessionId: string): void {
    this.channels.delete(sessionId);
  }

  dispose(): void {
    this.exited.clear();
    this.channels.clear();
  }
}
