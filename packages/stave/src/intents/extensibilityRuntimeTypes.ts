import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type ExtensibilityRuntimeAppIntent =
  | ({
      readonly kind: "plugins.configure";
      readonly pluginId: string;
      readonly configValues: Readonly<Record<string, string>>;
      readonly secretDrafts?: Readonly<Record<string, string>>;
    } & JsonObject)
  | ({
      readonly kind: "plugins.testConnection";
      readonly pluginId: string;
    } & JsonObject)
  | ({
      readonly kind: "plugins.reconnect";
      readonly pluginId: string;
    } & JsonObject)
  | ({
      readonly kind: "plugins.action";
      readonly pluginId: string;
      readonly panelId: string;
      readonly action: string;
      readonly payloadJson?: string;
    } & JsonObject);

export type ExtensibilityRuntimeParsedOverrides = {
  readonly "plugins.configure": {
    readonly kind: "plugins.configure";
    readonly pluginId: NonEmptyTrimmedString;
    readonly configValues: Readonly<Record<string, string>>;
    readonly secretDrafts?: Readonly<Record<string, string>>;
  };
  readonly "plugins.testConnection": {
    readonly kind: "plugins.testConnection";
    readonly pluginId: NonEmptyTrimmedString;
  };
  readonly "plugins.reconnect": {
    readonly kind: "plugins.reconnect";
    readonly pluginId: NonEmptyTrimmedString;
  };
  readonly "plugins.action": {
    readonly kind: "plugins.action";
    readonly pluginId: NonEmptyTrimmedString;
    readonly panelId: NonEmptyTrimmedString;
    readonly action: NonEmptyTrimmedString;
    readonly payloadJson?: NonEmptyTrimmedString;
  };
};
