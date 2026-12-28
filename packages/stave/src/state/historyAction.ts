import type { ThreadModel } from "../types/threadPanel";
import type { SessionBookmarksMap } from "./sessionBookmarks";

export interface HistoryAction {
  readonly id: string;
  readonly mode: "edit" | "retry" | "fork";
  readonly toolId: string;
  readonly retrySelection?: ThreadModel;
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

export interface ResponseHistory {
  readonly bookmarkedBlockIdsBySession: SessionBookmarksMap;
  readonly lastEpochBySession: Readonly<Record<string, number>>;
  readonly lastSeqBySession: Readonly<Record<string, number>>;
  readonly loadedSessionIds: Readonly<Record<string, true>>;
  readonly loadingSessionIds: Readonly<Record<string, true>>;
  readonly processesBySession: Readonly<
    Record<string, import("./sessionProcesses").SessionProcessList>
  >;
  readonly resourcesBySession: Readonly<
    Record<string, import("./conversationResources").ResourcePage>
  >;
  readonly findBySession: Readonly<Record<string, import("./conversationFind").ConversationFind>>;
  readonly responsePicking: Readonly<Record<string, true>>;
  readonly transcript?: {
    readonly id: string;
    readonly token: string;
    readonly delivering?: boolean;
  };
  readonly historyActions: Readonly<Record<string, HistoryAction>>;
  readonly historyBySession: Readonly<
    Record<string, { readonly cursor: number; readonly epoch: number; readonly failed?: boolean }>
  >;
  readonly sessionBlockLruOrder: readonly string[];
}
