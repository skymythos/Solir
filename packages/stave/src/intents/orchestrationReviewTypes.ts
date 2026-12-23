import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type OrchestrationReviewAppIntent =
  | ({
      readonly kind: "review.addDiffNote";
      readonly projectId: string;
      readonly filePath: string;
      readonly lineStart?: number;
      readonly side?: "old" | "new";
      readonly noteId?: string;
      readonly lineNumber?: number | null;
      readonly lineText: string;
      readonly comment: string;
    } & JsonObject)
  | ({
      readonly kind: "review.removeDiffNote";
      readonly projectId: string;
      readonly noteId: string;
    } & JsonObject)
  | ({ readonly kind: "review.clearDiffNotes"; readonly projectId: string } & JsonObject)
  | ({
      readonly kind: "review.deliverNotes";
      readonly projectId: string;
      readonly sessionId: string;
      readonly summaryPrompt?: string;
    } & JsonObject)
  | ({ readonly kind: "attention.ackSession"; readonly sessionId: string } & JsonObject);

export type OrchestrationReviewParsedOverrides = {
  readonly "review.addDiffNote": {
    readonly kind: "review.addDiffNote";
    readonly projectId: NonEmptyTrimmedString;
    readonly filePath: NonEmptyTrimmedString;
    readonly lineNumber: number | null;
    readonly lineStart?: number;
    readonly side?: "old" | "new";
    readonly noteId?: NonEmptyTrimmedString;
    readonly lineText: string;
    readonly comment: NonEmptyTrimmedString;
  };
  readonly "review.removeDiffNote": {
    readonly kind: "review.removeDiffNote";
    readonly projectId: NonEmptyTrimmedString;
    readonly noteId: NonEmptyTrimmedString;
  };
  readonly "review.clearDiffNotes": {
    readonly kind: "review.clearDiffNotes";
    readonly projectId: NonEmptyTrimmedString;
  };
  readonly "review.deliverNotes": {
    readonly kind: "review.deliverNotes";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId: NonEmptyTrimmedString;
    readonly summaryPrompt?: NonEmptyTrimmedString;
  };
  readonly "attention.ackSession": {
    readonly kind: "attention.ackSession";
    readonly sessionId: NonEmptyTrimmedString;
  };
};
