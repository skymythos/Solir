export interface HistoryAction {
  readonly id: string;
  readonly mode: "edit" | "retry" | "fork";
  readonly blockId: string;
  readonly eventSeq: number;
  readonly sessionId: string;
  readonly epoch: number;
  readonly revision: string;
  readonly text: string;
  readonly reviewedNewer?: boolean;
  readonly pending?: boolean;
  readonly error?: "changed" | "failed" | "uncertain";
}
