import type { MaasConnectorType } from "@solir/protocol";
import type { NonBlankString, NonEmptyTrimmedString } from "./parsePrimitives";
import type { AppIntent, IntentByKind } from "./types";

export type ParsedIntentOverrides = {
  readonly "session.create": {
    readonly kind: "session.create";
    readonly title: NonEmptyTrimmedString;
    readonly cli?: NonEmptyTrimmedString;
    readonly projectId?: NonEmptyTrimmedString;
  };
  readonly "session.fork": {
    readonly kind: "session.fork";
    readonly sessionId: NonEmptyTrimmedString;
    readonly newWorktree: boolean;
  };
  readonly "session.setArchived": {
    readonly kind: "session.setArchived";
    readonly sessionId: NonEmptyTrimmedString;
    readonly archived: boolean;
  };
  readonly "chat.send": {
    readonly kind: "chat.send";
    readonly sessionId: NonEmptyTrimmedString;
    readonly prompt: NonEmptyTrimmedString;
    readonly cli: NonEmptyTrimmedString;
    readonly model?: NonEmptyTrimmedString;
    readonly effort?: NonEmptyTrimmedString;
    readonly attachments?: readonly string[];
    readonly mountedSkills?: readonly string[];
    readonly mountedMcps?: readonly string[];
    readonly idempotencyKey: NonEmptyTrimmedString;
  };
  readonly "sidechat.send": {
    readonly kind: "sidechat.send";
    readonly prompt: NonEmptyTrimmedString;
    readonly idempotencyKey: NonEmptyTrimmedString;
  };
  readonly "project.create": {
    readonly kind: "project.create";
    readonly name: NonEmptyTrimmedString;
    readonly dir: NonEmptyTrimmedString;
    readonly dirs?: readonly string[];
    readonly coordinatorCli: NonEmptyTrimmedString;
  };
  readonly "project.setArchived": {
    readonly kind: "project.setArchived";
    readonly projectId: NonEmptyTrimmedString;
    readonly archived: boolean;
  };
  readonly "project.delete": {
    readonly kind: "project.delete";
    readonly projectId: NonEmptyTrimmedString;
  };
  readonly "sandbox.importAuth": {
    readonly kind: "sandbox.importAuth";
    readonly toolId: NonEmptyTrimmedString;
    readonly profileId: NonEmptyTrimmedString;
  };
  readonly "tools.scan": {
    readonly kind: "tools.scan";
    readonly includeAuthCheck: boolean;
  };
  readonly "secrets.set": {
    readonly kind: "secrets.set";
    readonly key: NonEmptyTrimmedString;
    readonly value: NonBlankString;
  };
  readonly "secrets.delete": {
    readonly kind: "secrets.delete";
    readonly key: NonEmptyTrimmedString;
  };
  readonly "maas.upsertProvider": {
    readonly kind: "maas.upsertProvider";
    readonly id?: NonEmptyTrimmedString;
    readonly name: NonEmptyTrimmedString;
    readonly baseUrl: NonEmptyTrimmedString;
    readonly connectorType: MaasConnectorType;
    readonly gatewayKind: "auto" | "apigo" | "generic";
    readonly enabled: boolean;
    readonly autoSync: boolean;
  };
  readonly "maas.deleteProvider": {
    readonly kind: "maas.deleteProvider";
    readonly providerId: NonEmptyTrimmedString;
  };
};

export type ParsedIntentByKind<K extends AppIntent["kind"]> = K extends keyof ParsedIntentOverrides
  ? ParsedIntentOverrides[K]
  : IntentByKind<K>;

export type ParsedAppIntent = {
  [K in AppIntent["kind"]]: ParsedIntentByKind<K>;
}[AppIntent["kind"]];

export type ParsedIntentRegistry = {
  readonly [K in AppIntent["kind"]]: (intent: ParsedIntentByKind<K>) => Promise<void> | void;
};

export type ParsedIntentResult =
  | { readonly ok: true; readonly intent: ParsedAppIntent }
  | { readonly ok: false; readonly toast?: string };
