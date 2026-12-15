import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type AccountUpdaterAppIntent =
  | ({ readonly kind: "sandbox.profileList" } & JsonObject)
  | ({
      readonly kind: "sandbox.profileUpsert";
      readonly id?: string;
      readonly name: string;
      readonly priority?: number;
      readonly emailHint?: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.profileDelete";
      readonly id: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.profileSetActive";
      readonly profileId: string;
      readonly sessionId?: string;
      readonly resumeAfterSwitch?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.profileSetFailover";
      readonly toolId: string;
      readonly autoSwitch: boolean;
      readonly failoverProfileIds?: readonly string[];
      readonly defaultCooldownSeconds?: number;
    } & JsonObject)
  | ({
      readonly kind: "tools.checkUpdates";
      readonly toolIds?: readonly string[];
      readonly forceRefresh?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "rateLimit.dismiss";
      readonly sessionId: string;
    } & JsonObject);

export type AccountUpdaterParsedOverrides = {
  readonly "sandbox.profileUpsert": {
    readonly kind: "sandbox.profileUpsert";
    readonly id?: NonEmptyTrimmedString;
    readonly name: NonEmptyTrimmedString;
    readonly priority: number;
    readonly emailHint?: NonEmptyTrimmedString;
  };
  readonly "sandbox.profileDelete": {
    readonly kind: "sandbox.profileDelete";
    readonly id: NonEmptyTrimmedString;
  };
  readonly "sandbox.profileSetActive": {
    readonly kind: "sandbox.profileSetActive";
    readonly profileId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly resumeAfterSwitch: boolean;
  };
  readonly "sandbox.profileSetFailover": {
    readonly kind: "sandbox.profileSetFailover";
    readonly toolId: NonEmptyTrimmedString;
    readonly autoSwitch: boolean;
    readonly failoverProfileIds?: readonly NonEmptyTrimmedString[];
    readonly defaultCooldownSeconds?: number;
  };
  readonly "tools.checkUpdates": {
    readonly kind: "tools.checkUpdates";
    readonly toolIds: readonly NonEmptyTrimmedString[];
    readonly forceRefresh: boolean;
  };
  readonly "tools.upgrade": {
    readonly kind: "tools.upgrade";
    readonly toolId: NonEmptyTrimmedString;
  };
  readonly "rateLimit.dismiss": {
    readonly kind: "rateLimit.dismiss";
    readonly sessionId: NonEmptyTrimmedString;
  };
};
