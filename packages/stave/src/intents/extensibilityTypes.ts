import type { ConfigImportSourceName, ImProviderName } from "@solir/protocol";
import type { JsonObject } from "../types/json";
import type {
  ExtensibilityRuntimeAppIntent,
  ExtensibilityRuntimeParsedOverrides,
} from "./extensibilityRuntimeTypes";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export function imChannelSecretKey(channelId: string): string {
  return `im:${channelId}:secret`;
}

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
  | ExtensibilityRuntimeAppIntent
  | ({
      readonly kind: "plugins.runAction";
      readonly pluginId: string;
      readonly panelId: string;
      readonly action: string;
      readonly projectId?: string;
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
    } & JsonObject)
  | ({
      readonly kind: "sessionImport.preview";
      readonly sources?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "sessionImport.apply";
      readonly candidateIds: readonly string[];
      readonly targetProjectId?: string;
    } & JsonObject)
  | ({ readonly kind: "im.channelsList" } & JsonObject)
  | ({
      readonly kind: "im.channelUpsert";
      readonly id?: string;
      readonly provider: ImProviderName;
      readonly displayName: string;
      readonly appId: string;
      readonly defaultChatId?: string;
      readonly defaultProjectId?: string;
      readonly locale?: string;
      readonly enabled?: boolean;
      readonly allowNonRedlineApproval?: boolean;
      readonly credentialKeyRef?: string;
    } & JsonObject)
  | ({
      readonly kind: "im.channelToggle";
      readonly id: string;
      readonly enabled: boolean;
    } & JsonObject)
  | ({
      readonly kind: "im.channelDelete";
      readonly id: string;
    } & JsonObject)
  | ({
      readonly kind: "updater.check";
      readonly manifestJson?: string;
      readonly channel?: string;
    } & JsonObject)
  | ({
      readonly kind: "updater.stage";
      readonly manifestJson: string;
      readonly bundlePath: string;
      readonly ed25519SigHex?: string;
      readonly mlDsa87SigHex?: string;
      readonly ed25519PubHex?: string;
      readonly mlDsa87PubHex?: string;
    } & JsonObject);

export type ExtensibilityParsedOverrides = ExtensibilityRuntimeParsedOverrides & {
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
  readonly "plugins.runAction": {
    readonly kind: "plugins.runAction";
    readonly pluginId: NonEmptyTrimmedString;
    readonly panelId: NonEmptyTrimmedString;
    readonly action: NonEmptyTrimmedString;
    readonly projectId?: NonEmptyTrimmedString;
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
  readonly "sessionImport.preview": {
    readonly kind: "sessionImport.preview";
    readonly sources?: readonly NonEmptyTrimmedString[];
  };
  readonly "sessionImport.apply": {
    readonly kind: "sessionImport.apply";
    readonly candidateIds: readonly NonEmptyTrimmedString[];
    readonly targetProjectId?: NonEmptyTrimmedString;
  };
  readonly "im.channelUpsert": {
    readonly kind: "im.channelUpsert";
    readonly id?: NonEmptyTrimmedString;
    readonly provider: ImProviderName;
    readonly displayName: NonEmptyTrimmedString;
    readonly appId: NonEmptyTrimmedString;
    readonly defaultChatId?: NonEmptyTrimmedString;
    readonly defaultProjectId?: NonEmptyTrimmedString;
    readonly locale?: NonEmptyTrimmedString;
    readonly enabled: boolean;
    readonly allowNonRedlineApproval: boolean;
    readonly credentialKeyRef?: NonEmptyTrimmedString;
  };
  readonly "im.channelToggle": {
    readonly kind: "im.channelToggle";
    readonly id: NonEmptyTrimmedString;
    readonly enabled: boolean;
  };
  readonly "im.channelDelete": {
    readonly kind: "im.channelDelete";
    readonly id: NonEmptyTrimmedString;
  };
  readonly "updater.check": {
    readonly kind: "updater.check";
    readonly manifestJson?: NonEmptyTrimmedString;
    readonly channel?: NonEmptyTrimmedString;
  };
  readonly "updater.stage": {
    readonly kind: "updater.stage";
    readonly manifestJson: NonEmptyTrimmedString;
    readonly bundlePath: NonEmptyTrimmedString;
    readonly ed25519SigHex?: NonEmptyTrimmedString;
    readonly mlDsa87SigHex?: NonEmptyTrimmedString;
    readonly ed25519PubHex?: NonEmptyTrimmedString;
    readonly mlDsa87PubHex?: NonEmptyTrimmedString;
  };
};
