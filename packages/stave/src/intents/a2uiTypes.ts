import type { JsonObject, JsonValue } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type A2uiAppIntent =
  | ({
      readonly kind: "a2ui.setDataValue";
      readonly blockId: string;
      readonly path: string;
      readonly value: JsonValue;
    } & JsonObject)
  | ({
      readonly kind: "a2ui.submitAction";
      readonly sessionId: string;
      readonly blockId: string;
      readonly surfaceId: string;
      readonly sourceComponentId: string;
      readonly actionName: string;
      readonly context: JsonObject;
      readonly idempotencyKey?: string;
    } & JsonObject);

export type A2uiParsedOverrides = {
  readonly "a2ui.setDataValue": {
    readonly kind: "a2ui.setDataValue";
    readonly blockId: NonEmptyTrimmedString;
    readonly path: string;
    readonly value: JsonValue;
  };
  readonly "a2ui.submitAction": {
    readonly kind: "a2ui.submitAction";
    readonly sessionId: NonEmptyTrimmedString;
    readonly blockId: NonEmptyTrimmedString;
    readonly surfaceId: NonEmptyTrimmedString;
    readonly sourceComponentId: NonEmptyTrimmedString;
    readonly actionName: NonEmptyTrimmedString;
    readonly context: JsonObject;
    readonly idempotencyKey?: NonEmptyTrimmedString;
  };
};
