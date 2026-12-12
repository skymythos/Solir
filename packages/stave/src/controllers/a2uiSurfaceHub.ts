import type { StreamBlock } from "@solir/protocol";
import { parseA2uiNDJSON, reduceA2uiMessages, setPointerValue } from "../a2ui/engine";
import type { A2uiBlobReader, A2uiSurfaceViewState } from "../a2ui/types";
import type { JsonValue } from "../types/json";

const ATTACHMENT_URI_RE = /^solir:\/\/attachments\/([^/]+)\/([a-fA-F0-9]{16,128})$/;

export function extractAttachmentBlobTarget(
  uri: string | undefined
): { readonly sessionId: string; readonly sha256: string } | null {
  if (!uri) return null;
  const match = ATTACHMENT_URI_RE.exec(uri.trim());
  if (!match) return null;
  const sessionId = match[1];
  const sha256 = match[2];
  if (!sessionId || !sha256) return null;
  return { sessionId, sha256 };
}

function buildErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export class A2uiSurfaceHub {
  private readonly views = new Map<string, A2uiSurfaceViewState>();
  private readonly rawContents = new Map<string, string>();
  private readonly loadedUris = new Map<string, string>();
  private readonly inflightUris = new Set<string>();
  private readonly listeners = new Map<string, Set<() => void>>();

  ingestBlock(block: StreamBlock, readBlob?: A2uiBlobReader): void {
    if (block.kind !== "a2ui") return;
    if (block.content.trim() !== "") {
      if (this.rawContents.get(block.id) === block.content) return;
      this.ingestRawText(block.id, block.content);
      return;
    }
    const uri = block.meta?.attachmentUri;
    if (!uri || !readBlob) return;
    if (this.loadedUris.get(block.id) === uri) return;
    const target = extractAttachmentBlobTarget(uri);
    if (!target) return;
    this.fetchOffloadedSurface(block.id, uri, target, readBlob);
  }

  ingestRawText(blockId: string, rawText: string): void {
    const prev = this.views.get(blockId);
    try {
      const messages = parseA2uiNDJSON(rawText);
      const snapshot = reduceA2uiMessages(null, messages);
      this.rawContents.set(blockId, rawText);
      this.views.set(blockId, {
        snapshot,
        loading: false,
        submitting: prev?.submitting ?? false,
        lastSubmittedAction: prev?.lastSubmittedAction ?? null,
        error: null,
      });
    } catch (err) {
      this.views.set(blockId, {
        snapshot: null,
        loading: false,
        submitting: false,
        lastSubmittedAction: prev?.lastSubmittedAction ?? null,
        error: buildErrorMessage(err),
      });
    }
    this.notify(blockId);
  }

  setLocalDataValue(blockId: string, path: string, value: JsonValue): void {
    const prev = this.views.get(blockId);
    if (!prev || !prev.snapshot) return;
    const nextModel = setPointerValue(prev.snapshot.dataModel, path, value);
    if (nextModel === prev.snapshot.dataModel) return;
    this.views.set(blockId, {
      ...prev,
      snapshot: { ...prev.snapshot, dataModel: nextModel },
    });
    this.notify(blockId);
  }

  setSubmitting(
    blockId: string,
    submitting: boolean,
    opts?: { readonly submittedAction?: string | null; readonly error?: string | null }
  ): void {
    const prev = this.views.get(blockId);
    if (!prev) return;
    let nextSubmitted = prev.lastSubmittedAction;
    if (opts && opts.submittedAction !== undefined) {
      nextSubmitted = opts.submittedAction;
    }
    let nextError = prev.error;
    if (opts && opts.error !== undefined) {
      nextError = opts.error;
    }
    this.views.set(blockId, {
      ...prev,
      submitting,
      lastSubmittedAction: nextSubmitted,
      error: nextError,
    });
    this.notify(blockId);
  }

  subscribe(blockId: string, listener: () => void): () => void {
    let set = this.listeners.get(blockId);
    if (!set) {
      set = new Set();
      this.listeners.set(blockId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(blockId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(blockId);
      }
    };
  }

  getSnapshot(blockId: string): A2uiSurfaceViewState | undefined {
    return this.views.get(blockId);
  }

  dispose(): void {
    this.views.clear();
    this.rawContents.clear();
    this.loadedUris.clear();
    this.inflightUris.clear();
    this.listeners.clear();
  }

  private fetchOffloadedSurface(
    blockId: string,
    uri: string,
    target: { readonly sessionId: string; readonly sha256: string },
    readBlob: A2uiBlobReader
  ): void {
    const inflightKey = `${blockId}:${uri}`;
    if (this.inflightUris.has(inflightKey)) return;
    this.inflightUris.add(inflightKey);
    const prev = this.views.get(blockId);
    this.views.set(blockId, {
      snapshot: prev?.snapshot ?? null,
      loading: true,
      submitting: false,
      lastSubmittedAction: prev?.lastSubmittedAction ?? null,
      error: null,
    });
    this.notify(blockId);
    void readBlob(target.sessionId, target.sha256)
      .then((bytes) => {
        this.inflightUris.delete(inflightKey);
        this.loadedUris.set(blockId, uri);
        const text = new TextDecoder().decode(bytes);
        this.ingestRawText(blockId, text);
      })
      .catch((err: unknown) => {
        this.inflightUris.delete(inflightKey);
        this.views.set(blockId, {
          snapshot: null,
          loading: false,
          submitting: false,
          lastSubmittedAction: null,
          error: buildErrorMessage(err),
        });
        this.notify(blockId);
      });
  }

  private notify(blockId: string): void {
    const set = this.listeners.get(blockId);
    if (!set) return;
    for (const listener of set) {
      listener();
    }
  }
}
