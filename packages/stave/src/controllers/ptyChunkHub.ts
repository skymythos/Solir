export interface PtyChunkEvent {
  readonly sessionId: string;
  readonly bytes: Uint8Array;
}

export interface PtyBinaryBridge {
  send(sessionId: string, bytes: ArrayBuffer): Promise<void>;
  onChunk?(
    cb: (chunk: { readonly sessionId: string; readonly bytes: ArrayBuffer }) => void
  ): () => void;
  onChunkBatch?(
    cb: (chunks: readonly { readonly sessionId: string; readonly bytes: ArrayBuffer }[]) => void
  ): () => void;
}

interface ElectronWindowWithPty {
  readonly solirHost?: unknown;
  readonly solirElectronBridge?: {
    readonly host?: unknown;
    readonly pty?: PtyBinaryBridge;
  };
}

const MAX_REPLAY_BYTES_PER_SESSION = 64 * 1024;

export function resolveWindowElectronPtyBridge(): PtyBinaryBridge | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as ElectronWindowWithPty;
  if (win.solirHost !== "electron") return null;
  const bridge = win.solirElectronBridge;
  if (!bridge || bridge.host !== "electron" || !bridge.pty) return null;
  if (typeof bridge.pty.send !== "function") return null;
  return bridge.pty;
}

export class PtyChunkHub {
  private readonly listenersBySession = new Map<string, Set<(bytes: Uint8Array) => void>>();
  private readonly replayBySession = new Map<string, Uint8Array[]>();
  private readonly replayBytesBySession = new Map<string, number>();

  push(sessionId: string, bytes: Uint8Array): void {
    if (!sessionId || bytes.byteLength === 0) return;
    this.appendReplay(sessionId, bytes);
    const listeners = this.listenersBySession.get(sessionId);
    if (!listeners) return;
    for (const cb of listeners) {
      cb(bytes);
    }
  }

  subscribe(sessionId: string, listener: (bytes: Uint8Array) => void): () => void {
    const history = this.replayBySession.get(sessionId);
    if (history) {
      for (const chunk of history) {
        listener(chunk);
      }
    }
    let set = this.listenersBySession.get(sessionId);
    if (!set) {
      set = new Set<(bytes: Uint8Array) => void>();
      this.listenersBySession.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listenersBySession.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listenersBySession.delete(sessionId);
      }
    };
  }

  clearSession(sessionId: string): void {
    this.replayBySession.delete(sessionId);
    this.replayBytesBySession.delete(sessionId);
  }

  dispose(): void {
    this.listenersBySession.clear();
    this.replayBySession.clear();
    this.replayBytesBySession.clear();
  }

  private appendReplay(sessionId: string, bytes: Uint8Array): void {
    let list = this.replayBySession.get(sessionId);
    if (!list) {
      list = [];
      this.replayBySession.set(sessionId, list);
    }
    list.push(bytes);
    let total = (this.replayBytesBySession.get(sessionId) ?? 0) + bytes.byteLength;
    while (total > MAX_REPLAY_BYTES_PER_SESSION && list.length > 1) {
      const dropped = list.shift();
      if (dropped) total -= dropped.byteLength;
    }
    this.replayBytesBySession.set(sessionId, total);
  }
}
