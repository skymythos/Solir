import {
  parseProjectReadFile,
  parseProjectRefreshDiff,
  parseWorkspaceTabClose,
  parseWorkspaceTabPromote,
  parseWorkspaceTabReorder,
  parseWorkspaceTabSelect,
  parseWorkspaceTabUpsert,
  parseWorktreeCreate,
  parseWorktreeDelete,
  parseWorktreeList,
  parseWorktreeSelect,
} from "./parseAde";
import {
  parseNonBlank,
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import {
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
import type { ParsedAppIntent, ParsedIntentResult } from "./parseTypes";
import type { AppIntent, IntentByKind } from "./types";

export {
  parseNonBlank,
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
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

const DEFAULT_SESSION_TITLE = "New Solir Session" as NonEmptyTrimmedString;
const DEFAULT_SANDBOX_PROFILE = "default" as NonEmptyTrimmedString;

function parseSessionCreate(intent: IntentByKind<"session.create">): ParsedIntentResult {
  const title = parseOptionalNonEmptyTrimmed(intent.title) ?? DEFAULT_SESSION_TITLE;
  return {
    ok: true,
    intent: {
      kind: "session.create",
      title,
      cli: parseOptionalNonEmptyTrimmed(intent.cli),
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
    },
  };
}

function parseSessionFork(intent: IntentByKind<"session.fork">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.fork",
      sessionId,
      newWorktree: intent.newWorktree ?? false,
    },
  };
}

function parseSessionSetArchived(intent: IntentByKind<"session.setArchived">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.setArchived",
      sessionId,
      archived: Boolean(intent.archived),
    },
  };
}

function parseChatSend(intent: IntentByKind<"chat.send">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  const prompt = parseNonEmptyTrimmed(intent.prompt);
  const cli = parseNonEmptyTrimmed(intent.cli);
  const idempotencyKey = parseNonEmptyTrimmed(intent.idempotencyKey);
  if (!sessionId || !prompt || !cli || !idempotencyKey) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "chat.send",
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
  "session.create": parseSessionCreate,
  "session.fork": parseSessionFork,
  "session.setArchived": parseSessionSetArchived,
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
  "browser.openTab": parseBrowserOpenTab,
  "browser.activateTab": parseBrowserActivateTab,
  "browser.closeTab": parseBrowserCloseTab,
  "browser.navigate": parseBrowserNavigate,
  "browser.setBounds": parseBrowserSetBounds,
  "workspaceTab.upsert": parseWorkspaceTabUpsert,
  "workspaceTab.close": parseWorkspaceTabClose,
  "workspaceTab.select": parseWorkspaceTabSelect,
  "workspaceTab.promote": parseWorkspaceTabPromote,
  "workspaceTab.reorder": parseWorkspaceTabReorder,
  "worktree.list": parseWorktreeList,
  "worktree.create": parseWorktreeCreate,
  "worktree.delete": parseWorktreeDelete,
  "worktree.select": parseWorktreeSelect,
  "project.refreshDiff": parseProjectRefreshDiff,
  "project.readFile": parseProjectReadFile,
};

export function parseIntentAtBoundary(intent: AppIntent): ParsedIntentResult {
  const parser = INTENT_PARSERS[intent.kind] as ((i: AppIntent) => ParsedIntentResult) | undefined;
  if (parser) {
    return parser(intent);
  }
  return { ok: true, intent: intent as ParsedAppIntent };
}
