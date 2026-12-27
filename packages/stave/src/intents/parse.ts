import { ACCOUNT_UPDATER_INTENT_PARSERS } from "./parseAccountUpdater";
import { parseA2uiSetDataValue, parseA2uiSubmitAction } from "./parseA2ui";
import {
  parseProjectReadFile,
  parseProjectRefreshDiff,
  parseWorkspaceTabClose,
  parseSetShortcuts,
  parseRecordShortcut,
  parseTabRename,
  parseWorkspaceTabPromote,
  parseWorkspaceTabReorder,
  parseWorkspaceTabSelect,
  parseWorkspaceTabUpsert,
  parseWorktreeCreate,
  parseWorktreeDelete,
  parseWorktreeList,
  parseWorktreeSelect,
} from "./parseWorkspace";
import {
  parseProjectLoadArtifacts,
  parseProjectLoadMemory,
  parseProjectArtifact,
  parseProjectSaveMemory,
} from "./parseKnowledge";
import { parseNonBlank, parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { NonEmptyTrimmedString } from "./parsePrimitives";
import { SESSION_INTENT_PARSERS } from "./parseSession";
import {
  BROWSER_TOOL_PARSERS,
  parseBrowserActivateTab,
  parseBrowserCloseTab,
  parseBrowserNavigate,
  parseBrowserOpenTab,
  parseBrowserSetBounds,
  parsePtyKill,
  parsePtyResize,
  parsePtySpawn,
  parsePtyWriteStdin,
} from "./parsePtyBrowser";
import { WORKSPACE_CATALOG_INTENT_PARSERS } from "./parseWorkspaceCatalog";
import { CONNECTOR_INTENT_PARSERS } from "./parseConnector";
import { EXTENSIBILITY_INTENT_PARSERS } from "./parseExtensibility";
import { ORCHESTRATION_INTENT_PARSERS } from "./parseOrchestration";
import { REMOTE_INTENT_PARSERS } from "./parseRemote";
import { STORAGE_HOST_INTENT_PARSERS } from "./parseStorageHost";
import { WORKSPACE_OPS_INTENT_PARSERS } from "./parseWorkspaceOps";
import type { ParsedAppIntent, ParsedIntentResult } from "./parseTypes";
import type { AppIntent, IntentByKind } from "./types";

export { parseNonBlank, parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
export {
  parsePrimaryTab,
  parseSettingsSection,
  parseWorkbenchTab,
  type NonBlankString,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
export type {
  ParsedAppIntent,
  ParsedIntentByKind,
  ParsedIntentOverrides,
  ParsedIntentRegistry,
  ParsedIntentResult,
} from "./parseTypes";

const DEFAULT_SANDBOX_PROFILE = "default" as NonEmptyTrimmedString;
function parseChatSend(intent: IntentByKind<"chat.send">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId) ?? "";
  if (!sessionId && (intent.isolated || intent.sessionId !== "")) return { ok: false };
  const prompt = parseNonEmptyTrimmed(intent.prompt);
  const cli = parseNonEmptyTrimmed(intent.cli);
  const idempotencyKey = parseNonEmptyTrimmed(intent.idempotencyKey);
  if (!prompt || !cli || !idempotencyKey) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "chat.send",
      ...(intent.verifyScriptSha256 && { verifyScriptSha256: intent.verifyScriptSha256 }),
      isolated: intent.isolated,
      sessionId,
      prompt,
      cli,
      model: parseOptionalNonEmptyTrimmed(intent.model),
      effort: parseOptionalNonEmptyTrimmed(intent.effort),
      attachments: intent.attachments,
      mountedSkills: intent.mountedSkills,
      mountedMcps: intent.mountedMcps,
      idempotencyKey,
    },
  };
}

function parseSideChatSend(intent: IntentByKind<"sidechat.send">): ParsedIntentResult {
  const prompt = parseNonEmptyTrimmed(intent.prompt);
  const idempotencyKey = parseNonEmptyTrimmed(intent.idempotencyKey);
  if (!prompt || !idempotencyKey) return { ok: false };
  return {
    ok: true,
    intent: { kind: "sidechat.send", prompt, idempotencyKey },
  };
}

function parseProjectCreate(intent: IntentByKind<"project.create">): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  const dir = parseNonEmptyTrimmed(intent.dir);
  const coordinatorCli = parseNonEmptyTrimmed(intent.coordinatorCli);
  if (!name || !dir || !coordinatorCli) return { ok: false };
  return {
    ok: true,
    intent: { kind: "project.create", name, dir, dirs: intent.dirs, coordinatorCli },
  };
}

function parseProjectSetArchived(intent: IntentByKind<"project.setArchived">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "project.setArchived",
      projectId,
      archived: Boolean(intent.archived),
    },
  };
}

function parseProjectDelete(intent: IntentByKind<"project.delete">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "project.delete", projectId },
  };
}

function parseSandboxImportAuth(intent: IntentByKind<"sandbox.importAuth">): ParsedIntentResult {
  const toolId = parseNonEmptyTrimmed(intent.toolId);
  if (!toolId) return { ok: false };
  const profileId = parseOptionalNonEmptyTrimmed(intent.profileId) ?? DEFAULT_SANDBOX_PROFILE;
  return {
    ok: true,
    intent: { kind: "sandbox.importAuth", toolId, profileId },
  };
}

function parseToolsScan(intent: IntentByKind<"tools.scan">): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "tools.scan",
      includeAuthCheck: intent.includeAuthCheck ?? false,
    },
  };
}

function parseSecretsSet(intent: IntentByKind<"secrets.set">): ParsedIntentResult {
  const key = parseNonEmptyTrimmed(intent.key);
  const value = parseNonBlank(intent.value);
  if (!key || !value) {
    return { ok: false, toast: "Secret key and value are required" };
  }
  return { ok: true, intent: { kind: "secrets.set", key, value } };
}

function parseSecretsDelete(intent: IntentByKind<"secrets.delete">): ParsedIntentResult {
  const key = parseNonEmptyTrimmed(intent.key);
  if (!key) return { ok: false };
  return { ok: true, intent: { kind: "secrets.delete", key } };
}

const DEFAULT_MAAS_NAME = "Custom MaaS" as NonEmptyTrimmedString;

function parseMaasUpsertProvider(intent: IntentByKind<"maas.upsertProvider">): ParsedIntentResult {
  const baseUrl = parseNonEmptyTrimmed(intent.baseUrl);
  if (!baseUrl) return { ok: false };
  const name = parseOptionalNonEmptyTrimmed(intent.name) ?? DEFAULT_MAAS_NAME;
  return {
    ok: true,
    intent: {
      kind: "maas.upsertProvider",
      id: parseOptionalNonEmptyTrimmed(intent.id),
      name,
      baseUrl,
      connectorType: intent.connectorType ?? "generic",
      gatewayKind: intent.gatewayKind ?? "auto",
      enabled: intent.enabled ?? true,
      autoSync: intent.autoSync ?? true,
    },
  };
}

function parseMaasDeleteProvider(intent: IntentByKind<"maas.deleteProvider">): ParsedIntentResult {
  const providerId = parseNonEmptyTrimmed(intent.providerId);
  if (!providerId) return { ok: false };
  return { ok: true, intent: { kind: "maas.deleteProvider", providerId } };
}

const INTENT_PARSERS: Readonly<
  Partial<{
    [K in AppIntent["kind"]]: (intent: IntentByKind<K>) => ParsedIntentResult;
  }>
> = {
  ...SESSION_INTENT_PARSERS,
  "chat.send": parseChatSend,
  "sidechat.send": parseSideChatSend,
  "project.create": parseProjectCreate,
  "project.setArchived": parseProjectSetArchived,
  "project.delete": parseProjectDelete,
  "sandbox.importAuth": parseSandboxImportAuth,
  "tools.scan": parseToolsScan,
  "secrets.set": parseSecretsSet,
  "secrets.delete": parseSecretsDelete,
  "maas.upsertProvider": parseMaasUpsertProvider,
  "maas.deleteProvider": parseMaasDeleteProvider,
  "pty.spawn": parsePtySpawn,
  "pty.resize": parsePtyResize,
  "pty.kill": parsePtyKill,
  "pty.writeStdin": parsePtyWriteStdin,
  ...BROWSER_TOOL_PARSERS,
  "browser.openTab": parseBrowserOpenTab,
  "browser.activateTab": parseBrowserActivateTab,
  "browser.closeTab": parseBrowserCloseTab,
  "browser.navigate": parseBrowserNavigate,
  "browser.setBounds": parseBrowserSetBounds,
  "workspaceTab.upsert": parseWorkspaceTabUpsert,
  "workspace.setShortcuts": parseSetShortcuts,
  "workspace.recordShortcut": parseRecordShortcut,
  "workspaceTab.rename": parseTabRename,
  "workspaceTab.close": parseWorkspaceTabClose,
  "workspaceTab.resolveFileClose": (intent) => {
    if (!intent.token || typeof intent.discard !== "boolean") return { ok: false };
    return { ok: true, intent };
  },
  "workspaceTab.select": parseWorkspaceTabSelect,
  "workspaceTab.promote": parseWorkspaceTabPromote,
  "workspaceTab.reorder": parseWorkspaceTabReorder,
  "worktree.list": parseWorktreeList,
  "worktree.create": parseWorktreeCreate,
  "worktree.delete": parseWorktreeDelete,
  "worktree.select": parseWorktreeSelect,
  "project.refreshDiff": parseProjectRefreshDiff,
  "project.readFile": parseProjectReadFile,
  "project.loadMemory": parseProjectLoadMemory,
  "project.saveMemory": parseProjectSaveMemory,
  "project.loadArtifacts": parseProjectLoadArtifacts,
  "project.readArtifact": parseProjectArtifact,
  "project.deleteArtifact": parseProjectArtifact,
  "a2ui.setDataValue": parseA2uiSetDataValue,
  "a2ui.submitAction": parseA2uiSubmitAction,
  ...WORKSPACE_CATALOG_INTENT_PARSERS,
  ...CONNECTOR_INTENT_PARSERS,
  ...ORCHESTRATION_INTENT_PARSERS,
  ...EXTENSIBILITY_INTENT_PARSERS,
  ...REMOTE_INTENT_PARSERS,
  ...ACCOUNT_UPDATER_INTENT_PARSERS,
  ...STORAGE_HOST_INTENT_PARSERS,
  ...WORKSPACE_OPS_INTENT_PARSERS,
};

export function parseIntentAtBoundary(intent: AppIntent): ParsedIntentResult {
  const parser = INTENT_PARSERS[intent.kind] as ((i: AppIntent) => ParsedIntentResult) | undefined;
  if (parser) {
    return parser(intent);
  }
  return { ok: true, intent: intent as ParsedAppIntent };
}
