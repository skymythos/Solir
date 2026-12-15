import type {
  MaasConnectorType,
  PtyProfileName,
  WorkspaceLayoutMode,
  WorkspaceTabDescriptor,
} from "@solir/protocol";
import type { BrowserBoundsRect, BrowserPartitionMode } from "../state/store";
import type { AccountUpdaterParsedOverrides } from "./accountUpdaterTypes";
import type { A2uiParsedOverrides } from "./a2uiTypes";
import type { NonBlankString, NonEmptyTrimmedString } from "./parsePrimitives";
import type { ParsedSessionOverrides } from "./parseSession";
import type { AppIntent, IntentByKind } from "./types";
import type { WorkspaceCatalogParsedOverrides } from "./workspaceCatalogTypes";
import type { ConnectorParsedOverrides } from "./connectorTypes";
import type { ExtensibilityParsedOverrides } from "./extensibilityTypes";
import type { OrchestrationParsedOverrides } from "./orchestrationTypes";
import type { RemoteParsedOverrides } from "./remoteTypes";
import type { SessionRevertParsedOverrides } from "./sessionRevertTypes";
import type { StorageHostParsedOverrides } from "./storageHostTypes";
import type { WorkspaceOpsParsedOverrides } from "./workspaceOpsTypes";

export type ParsedIntentOverrides = A2uiParsedOverrides &
  ParsedSessionOverrides &
  WorkspaceCatalogParsedOverrides &
  ConnectorParsedOverrides &
  OrchestrationParsedOverrides &
  ExtensibilityParsedOverrides &
  RemoteParsedOverrides &
  SessionRevertParsedOverrides &
  AccountUpdaterParsedOverrides &
  StorageHostParsedOverrides &
  WorkspaceOpsParsedOverrides & {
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
    readonly "pty.spawn": {
      readonly kind: "pty.spawn";
      readonly profile: PtyProfileName;
      readonly projectId?: NonEmptyTrimmedString;
      readonly cwd?: NonEmptyTrimmedString;
      readonly cols: number;
      readonly rows: number;
      readonly shell?: NonEmptyTrimmedString;
    };
    readonly "pty.resize": {
      readonly kind: "pty.resize";
      readonly sessionId: NonEmptyTrimmedString;
      readonly cols: number;
      readonly rows: number;
    };
    readonly "pty.kill": {
      readonly kind: "pty.kill";
      readonly sessionId: NonEmptyTrimmedString;
    };
    readonly "pty.writeStdin": {
      readonly kind: "pty.writeStdin";
      readonly sessionId: NonEmptyTrimmedString;
      readonly data: string;
    };
    readonly "browser.openTab": {
      readonly kind: "browser.openTab";
      readonly tabId?: NonEmptyTrimmedString;
      readonly url: NonEmptyTrimmedString;
      readonly mode: BrowserPartitionMode;
      readonly bounds?: BrowserBoundsRect;
      readonly allowedHosts?: readonly string[];
    };
    readonly "browser.activateTab": {
      readonly kind: "browser.activateTab";
      readonly tabId: NonEmptyTrimmedString;
      readonly bounds?: BrowserBoundsRect;
    };
    readonly "browser.closeTab": {
      readonly kind: "browser.closeTab";
      readonly tabId: NonEmptyTrimmedString;
    };
    readonly "browser.navigate": {
      readonly kind: "browser.navigate";
      readonly tabId?: NonEmptyTrimmedString;
      readonly url: NonEmptyTrimmedString;
      readonly actor: "user" | "agent";
      readonly allowedHosts?: readonly string[];
    };
    readonly "browser.setBounds": {
      readonly kind: "browser.setBounds";
      readonly bounds: BrowserBoundsRect;
    };
    readonly "workspaceTab.upsert": {
      readonly kind: "workspaceTab.upsert";
      readonly tab: WorkspaceTabDescriptor;
      readonly activate: boolean;
      readonly layoutMode?: WorkspaceLayoutMode;
    };
    readonly "workspaceTab.close": {
      readonly kind: "workspaceTab.close";
      readonly tabId: NonEmptyTrimmedString;
    };
    readonly "workspaceTab.select": {
      readonly kind: "workspaceTab.select";
      readonly tabId: NonEmptyTrimmedString;
      readonly layoutMode?: WorkspaceLayoutMode;
    };
    readonly "workspaceTab.promote": {
      readonly kind: "workspaceTab.promote";
      readonly tabId: NonEmptyTrimmedString;
    };
    readonly "workspaceTab.reorder": {
      readonly kind: "workspaceTab.reorder";
      readonly tabIds: readonly NonEmptyTrimmedString[];
    };
    readonly "worktree.list": {
      readonly kind: "worktree.list";
      readonly projectId: NonEmptyTrimmedString;
    };
    readonly "worktree.create": {
      readonly kind: "worktree.create";
      readonly projectId: NonEmptyTrimmedString;
      readonly name: NonEmptyTrimmedString;
      readonly branch?: NonEmptyTrimmedString;
      readonly baseRef?: NonEmptyTrimmedString;
    };
    readonly "worktree.delete": {
      readonly kind: "worktree.delete";
      readonly projectId: NonEmptyTrimmedString;
      readonly worktreeId?: NonEmptyTrimmedString;
      readonly path?: NonEmptyTrimmedString;
      readonly force: boolean;
    };
    readonly "worktree.select": {
      readonly kind: "worktree.select";
      readonly projectId: NonEmptyTrimmedString;
      readonly path: NonEmptyTrimmedString;
    };
    readonly "project.refreshDiff": {
      readonly kind: "project.refreshDiff";
      readonly projectId: NonEmptyTrimmedString;
      readonly sessionId?: NonEmptyTrimmedString;
    };
    readonly "project.readFile": {
      readonly kind: "project.readFile";
      readonly projectId?: NonEmptyTrimmedString;
      readonly path: NonEmptyTrimmedString;
      readonly line?: number;
    };
    readonly "project.loadMemory": {
      readonly kind: "project.loadMemory";
      readonly projectId: NonEmptyTrimmedString;
    };
    readonly "project.saveMemory": {
      readonly kind: "project.saveMemory";
      readonly projectId: NonEmptyTrimmedString;
      readonly content: string;
      readonly expectedRevision?: NonEmptyTrimmedString;
    };
    readonly "project.loadArtifacts": {
      readonly kind: "project.loadArtifacts";
      readonly projectId: NonEmptyTrimmedString;
    };
    readonly "project.readArtifact": {
      readonly kind: "project.readArtifact";
      readonly projectId: NonEmptyTrimmedString;
      readonly path: NonEmptyTrimmedString;
    };
    readonly "project.deleteArtifact": {
      readonly kind: "project.deleteArtifact";
      readonly projectId: NonEmptyTrimmedString;
      readonly path: NonEmptyTrimmedString;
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
