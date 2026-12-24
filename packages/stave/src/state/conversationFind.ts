export interface ConversationMatch {
  readonly blockId: string;
  readonly epoch: number;
  readonly eventSeq: number;
  readonly offset: number;
  readonly length: number;
  readonly snippet: string;
}

export interface ConversationFind {
  readonly query: string;
  readonly regex: boolean;
  readonly wholeWord: boolean;
  readonly caseSensitive: boolean;
  readonly status: "ready" | "pending" | "loading" | "invalid" | "failed" | "stale";
  readonly hits: readonly ConversationMatch[];
  readonly index: number;
  readonly truncated: boolean;
  readonly anchor?: string;
  readonly focus: number;
  readonly jumpOnly?: boolean;
}

export const emptyFind: ConversationFind = {
  query: "",
  regex: false,
  wholeWord: false,
  caseSensitive: false,
  status: "ready",
  hits: [],
  index: 0,
  truncated: false,
  focus: 0,
};
