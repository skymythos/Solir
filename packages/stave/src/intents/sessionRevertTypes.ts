import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type SessionRevertAppIntent =
  | ({
      readonly kind: "session.revert";
      readonly sessionId: string;
      readonly checkpointId?: string;
      readonly upToSeq?: number;
      readonly revertGit: boolean;
      readonly revertChat: boolean;
    } & JsonObject)
  | ({
      readonly kind: "session.loadBlocks";
      readonly sessionId: string;
      readonly force?: boolean;
      readonly older?: boolean;
    } & JsonObject);

export type SessionRevertParsedOverrides = {
  readonly "session.revert": {
    readonly kind: "session.revert";
    readonly sessionId: NonEmptyTrimmedString;
    readonly checkpointId?: NonEmptyTrimmedString;
    readonly upToSeq?: number;
    readonly revertGit: boolean;
    readonly revertChat: boolean;
  };
  readonly "session.loadBlocks": {
    readonly kind: "session.loadBlocks";
    readonly sessionId: NonEmptyTrimmedString;
    readonly force: boolean;
    readonly older?: boolean;
  };
};
