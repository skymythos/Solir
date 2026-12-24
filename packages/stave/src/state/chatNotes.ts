export type ChatNotePanel =
  | { readonly kind: "memory" }
  | {
      readonly kind: "feedback";
      readonly blockId: string;
      readonly eventSeq: number;
      readonly rating: "up" | "down";
    };
export interface ChatNotes {
  readonly sessionId: string;
  readonly version: string;
  readonly use: boolean;
  readonly generate: boolean;
  readonly configured: boolean;
  readonly inheritUse: boolean;
  readonly epoch: number;
  readonly summaryAvailable: boolean;
  readonly started: boolean;
  readonly feedback: ReadonlyMap<string, { readonly rating: string; readonly detail: string }>;
}

export interface NotesView {
  readonly panel?: ChatNotePanel;
  readonly data?: ChatNotes;
  readonly summary?: string;
  readonly pending?: "read" | "save" | "summary";
  readonly error?: boolean;
}
