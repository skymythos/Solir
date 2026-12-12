import type { AutomationTriggerKindName } from "@solir/protocol";
import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const DEFAULT_CLI = "claude" as NonEmptyTrimmedString;
const DEFAULT_SCHEDULE = "manual" as NonEmptyTrimmedString;
const AUTOMATION_TRIGGER_KINDS: ReadonlySet<string> = new Set<AutomationTriggerKindName>([
  "manual",
  "cron",
  "one_shot",
  "git",
  "file",
  "im",
]);

function parseOptionalTriggerKind(
  raw: AutomationTriggerKindName | undefined
): AutomationTriggerKindName | undefined | "invalid" {
  if (raw === undefined) return undefined;
  if (!AUTOMATION_TRIGGER_KINDS.has(raw)) return "invalid";
  return raw;
}

function parseOptionalNonNegativeInt(raw: number | undefined): number | undefined | "invalid" {
  if (raw === undefined) return undefined;
  if (!Number.isInteger(raw) || raw < 0) return "invalid";
  return raw;
}

function hasInvalidAutomationOptions(
  triggerKind: AutomationTriggerKindName | undefined | "invalid",
  maxConcurrency: number | undefined | "invalid",
  wakeSettleSec: number | undefined | "invalid"
): boolean {
  return triggerKind === "invalid" || maxConcurrency === "invalid" || wakeSettleSec === "invalid";
}

export function parseProfileUpsert(intent: IntentByKind<"profile.upsert">): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  if (!name) return { ok: false, toast: "Employee name is required" };
  return {
    ok: true,
    intent: {
      kind: "profile.upsert",
      id: parseOptionalNonEmptyTrimmed(intent.id),
      name,
      role: parseOptionalNonEmptyTrimmed(intent.role),
      description: parseOptionalNonEmptyTrimmed(intent.description),
      defaultModelId: parseOptionalNonEmptyTrimmed(intent.defaultModelId) ?? DEFAULT_CLI,
      systemPrompt: parseOptionalNonEmptyTrimmed(intent.systemPrompt),
    },
  };
}

export function parseProfileDelete(intent: IntentByKind<"profile.delete">): ParsedIntentResult {
  const profileId = parseNonEmptyTrimmed(intent.profileId);
  if (!profileId) return { ok: false };
  return { ok: true, intent: { kind: "profile.delete", profileId } };
}

export function parseAutomationUpsert(
  intent: IntentByKind<"automation.upsert">
): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  const prompt = parseNonEmptyTrimmed(intent.prompt);
  if (!name || !prompt) {
    return { ok: false, toast: "Automation name and prompt are required" };
  }
  const triggerKind = parseOptionalTriggerKind(intent.triggerKind);
  const maxConcurrency = parseOptionalNonNegativeInt(intent.maxConcurrency);
  const wakeSettleSec = parseOptionalNonNegativeInt(intent.wakeSettleSec);
  if (hasInvalidAutomationOptions(triggerKind, maxConcurrency, wakeSettleSec)) {
    return { ok: false };
  }
  return {
    ok: true,
    intent: {
      kind: "automation.upsert",
      id: parseOptionalNonEmptyTrimmed(intent.id),
      name,
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
      toolId: parseOptionalNonEmptyTrimmed(intent.toolId) ?? DEFAULT_CLI,
      prompt,
      schedule: parseOptionalNonEmptyTrimmed(intent.schedule) ?? DEFAULT_SCHEDULE,
      enabled: intent.enabled ?? true,
      triggerKind: triggerKind as AutomationTriggerKindName | undefined,
      precheckCmd: parseOptionalNonEmptyTrimmed(intent.precheckCmd),
      maxConcurrency: maxConcurrency as number | undefined,
      wakeSettleSec: wakeSettleSec as number | undefined,
      triggerFilter: parseOptionalNonEmptyTrimmed(intent.triggerFilter),
    },
  };
}

export function parseAutomationDelete(
  intent: IntentByKind<"automation.delete">
): ParsedIntentResult {
  const automationId = parseNonEmptyTrimmed(intent.automationId);
  if (!automationId) return { ok: false };
  return { ok: true, intent: { kind: "automation.delete", automationId } };
}

export function parseAutomationRun(intent: IntentByKind<"automation.run">): ParsedIntentResult {
  const automationId = parseNonEmptyTrimmed(intent.automationId);
  if (!automationId) return { ok: false };
  return { ok: true, intent: { kind: "automation.run", automationId } };
}

export function parseComposerSeedDraft(
  intent: IntentByKind<"composer.seedDraft">
): ParsedIntentResult {
  const text = parseNonEmptyTrimmed(intent.text);
  if (!text) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "composer.seedDraft",
      text,
      switchToChat: Boolean(intent.switchToChat),
    },
  };
}

const MAX_QUOTE_TEXT_CHARS = 2000;

export function parseComposerSetQuote(
  intent: IntentByKind<"composer.setQuote">
): ParsedIntentResult {
  const blockId = parseNonEmptyTrimmed(intent.blockId);
  const rawText = parseNonEmptyTrimmed(intent.text);
  if (!blockId || !rawText) return { ok: false };
  let clamped: NonEmptyTrimmedString = rawText;
  if (rawText.length > MAX_QUOTE_TEXT_CHARS) {
    clamped = `${rawText.slice(0, MAX_QUOTE_TEXT_CHARS).trimEnd()}…` as NonEmptyTrimmedString;
  }
  return {
    ok: true,
    intent: {
      kind: "composer.setQuote",
      blockId,
      role: intent.role,
      sourceLabel: parseOptionalNonEmptyTrimmed(intent.sourceLabel),
      text: clamped,
    },
  };
}

export const WORKSPACE_CATALOG_INTENT_PARSERS = {
  "profile.upsert": parseProfileUpsert,
  "profile.delete": parseProfileDelete,
  "automation.upsert": parseAutomationUpsert,
  "automation.delete": parseAutomationDelete,
  "automation.run": parseAutomationRun,
  "composer.seedDraft": parseComposerSeedDraft,
  "composer.setQuote": parseComposerSetQuote,
} as const;
