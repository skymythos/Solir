import type { ConfigImportSourceName } from "@solir/protocol";
import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type ExtensibilityAppIntent =
  | ({
      readonly kind: "hooks.refresh";
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "hooks.reload";
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "hooks.test";
      readonly hookId: string;
      readonly projectId?: string;
      readonly sampleInputJson?: string;
    } & JsonObject)
  | ({
      readonly kind: "automation.refreshHistory";
      readonly automationId?: string;
      readonly limit?: number;
    } & JsonObject)
  | ({ readonly kind: "plugins.refresh" } & JsonObject)
  | ({
      readonly kind: "plugins.install";
      readonly pluginId: string;
      readonly consentFingerprint: string;
      readonly manifestJson?: string;
      readonly ed25519SigHex?: string;
      readonly mlDsa87SigHex?: string;
      readonly ed25519PubHex?: string;
      readonly mlDsa87PubHex?: string;
    } & JsonObject)
  | ({
      readonly kind: "plugins.update";
      readonly pluginId: string;
      readonly consentFingerprint: string;
      readonly reconsentApproved: boolean;
      readonly manifestJson?: string;
      readonly ed25519SigHex?: string;
      readonly mlDsa87SigHex?: string;
      readonly ed25519PubHex?: string;
      readonly mlDsa87PubHex?: string;
    } & JsonObject)
  | ({
      readonly kind: "plugins.toggle";
      readonly pluginId: string;
      readonly enabled: boolean;
    } & JsonObject)
  | ({
      readonly kind: "plugins.remove";
      readonly pluginId: string;
    } & JsonObject)
  | ({
      readonly kind: "plugins.configure";
      readonly pluginId: string;
      readonly configValues: Readonly<Record<string, string>>;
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
    } & JsonObject)
  | ({
      readonly kind: "configImport.preview";
      readonly sources?: readonly ConfigImportSourceName[];
    } & JsonObject)
  | ({
      readonly kind: "configImport.apply";
      readonly candidateIds: readonly string[];
      readonly targetProjectId?: string;
    } & JsonObject);

export type ExtensibilityParsedOverrides = {
  readonly "hooks.refresh": {
    readonly kind: "hooks.refresh";
    readonly projectId?: NonEmptyTrimmedString;
  };
  readonly "hooks.reload": {
    readonly kind: "hooks.reload";
    readonly projectId?: NonEmptyTrimmedString;
  };
  readonly "hooks.test": {
    readonly kind: "hooks.test";
    readonly hookId: NonEmptyTrimmedString;
    readonly projectId?: NonEmptyTrimmedString;
    readonly sampleInputJson?: NonEmptyTrimmedString;
  };
  readonly "automation.refreshHistory": {
    readonly kind: "automation.refreshHistory";
    readonly automationId?: NonEmptyTrimmedString;
    readonly limit: number;
  };
  readonly "plugins.install": {
    readonly kind: "plugins.install";
    readonly pluginId: NonEmptyTrimmedString;
    readonly consentFingerprint: NonEmptyTrimmedString;
    readonly manifestJson?: NonEmptyTrimmedString;
    readonly ed25519SigHex?: NonEmptyTrimmedString;
    readonly mlDsa87SigHex?: NonEmptyTrimmedString;
    readonly ed25519PubHex?: NonEmptyTrimmedString;
    readonly mlDsa87PubHex?: NonEmptyTrimmedString;
  };
  readonly "plugins.update": {
    readonly kind: "plugins.update";
    readonly pluginId: NonEmptyTrimmedString;
    readonly consentFingerprint: NonEmptyTrimmedString;
    readonly reconsentApproved: boolean;
    readonly manifestJson?: NonEmptyTrimmedString;
    readonly ed25519SigHex?: NonEmptyTrimmedString;
    readonly mlDsa87SigHex?: NonEmptyTrimmedString;
    readonly ed25519PubHex?: NonEmptyTrimmedString;
    readonly mlDsa87PubHex?: NonEmptyTrimmedString;
  };
  readonly "plugins.toggle": {
    readonly kind: "plugins.toggle";
    readonly pluginId: NonEmptyTrimmedString;
    readonly enabled: boolean;
  };
  readonly "plugins.remove": {
    readonly kind: "plugins.remove";
    readonly pluginId: NonEmptyTrimmedString;
  };
  readonly "plugins.configure": {
    readonly kind: "plugins.configure";
    readonly pluginId: NonEmptyTrimmedString;
    readonly configValues: Readonly<Record<string, string>>;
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
  readonly "configImport.preview": {
    readonly kind: "configImport.preview";
    readonly sources?: readonly ConfigImportSourceName[];
  };
  readonly "configImport.apply": {
    readonly kind: "configImport.apply";
    readonly candidateIds: readonly NonEmptyTrimmedString[];
    readonly targetProjectId?: NonEmptyTrimmedString;
  };
};
