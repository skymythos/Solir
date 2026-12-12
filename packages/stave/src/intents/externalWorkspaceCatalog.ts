import type { AutomationTriggerKindName } from "@solir/protocol";
import {
  failExternalField as fail,
  optBool,
  optOneOf,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { WorkspaceCatalogAppIntent } from "./workspaceCatalogTypes";

const QUOTE_ROLES: readonly ("user" | "assistant")[] = ["user", "assistant"];
const AUTOMATION_TRIGGER_KINDS: readonly AutomationTriggerKindName[] = [
  "manual",
  "cron",
  "one_shot",
  "git",
  "file",
  "im",
];

export type WorkspaceCatalogIntentKind = WorkspaceCatalogAppIntent["kind"];

function optNullableStr(obj: Obj, field: string, kind: string): string | null | undefined {
  const v = obj[field];
  if (v === undefined || v === null) return v;
  if (typeof v !== "string") fail(kind, field);
  return v;
}

function optNum(obj: Obj, field: string, kind: string): number | undefined {
  const v = obj[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

export const EXTERNAL_WORKSPACE_CATALOG_PARSERS: Readonly<
  Record<WorkspaceCatalogIntentKind, (o: Obj) => WorkspaceCatalogAppIntent>
> = {
  "profile.upsert": (o) => ({
    kind: "profile.upsert",
    id: optStr(o, "id", "profile.upsert"),
    name: reqStr(o, "name", "profile.upsert"),
    role: optStr(o, "role", "profile.upsert"),
    description: optStr(o, "description", "profile.upsert"),
    defaultModelId: optStr(o, "defaultModelId", "profile.upsert"),
    systemPrompt: optStr(o, "systemPrompt", "profile.upsert"),
  }),
  "profile.delete": (o) => ({
    kind: "profile.delete",
    profileId: reqStr(o, "profileId", "profile.delete"),
  }),
  "automation.upsert": (o) => ({
    kind: "automation.upsert",
    id: optStr(o, "id", "automation.upsert"),
    name: reqStr(o, "name", "automation.upsert"),
    projectId: optStr(o, "projectId", "automation.upsert"),
    toolId: optStr(o, "toolId", "automation.upsert"),
    prompt: reqStr(o, "prompt", "automation.upsert"),
    schedule: optStr(o, "schedule", "automation.upsert"),
    enabled: optBool(o, "enabled", "automation.upsert"),
    triggerKind: optOneOf(o, "triggerKind", AUTOMATION_TRIGGER_KINDS),
    precheckCmd: optStr(o, "precheckCmd", "automation.upsert"),
    maxConcurrency: optNum(o, "maxConcurrency", "automation.upsert"),
    wakeSettleSec: optNum(o, "wakeSettleSec", "automation.upsert"),
    triggerFilter: optStr(o, "triggerFilter", "automation.upsert"),
  }),
  "automation.delete": (o) => ({
    kind: "automation.delete",
    automationId: reqStr(o, "automationId", "automation.delete"),
  }),
  "automation.run": (o) => ({
    kind: "automation.run",
    automationId: reqStr(o, "automationId", "automation.run"),
  }),
  "ui.setEmployeeEditor": (o) => ({
    kind: "ui.setEmployeeEditor",
    open: reqBool(o, "open", "ui.setEmployeeEditor"),
    employeeId: optNullableStr(o, "employeeId", "ui.setEmployeeEditor"),
  }),
  "ui.setAutomationEditor": (o) => ({
    kind: "ui.setAutomationEditor",
    open: reqBool(o, "open", "ui.setAutomationEditor"),
    automationId: optNullableStr(o, "automationId", "ui.setAutomationEditor"),
  }),
  "composer.seedDraft": (o) => ({
    kind: "composer.seedDraft",
    text: reqStr(o, "text", "composer.seedDraft"),
    switchToChat: optBool(o, "switchToChat", "composer.seedDraft"),
  }),
  "composer.setQuote": (o) => ({
    kind: "composer.setQuote",
    blockId: reqStr(o, "blockId", "composer.setQuote"),
    role: reqOneOf(o, "role", QUOTE_ROLES),
    sourceLabel: optStr(o, "sourceLabel", "composer.setQuote"),
    text: reqStr(o, "text", "composer.setQuote"),
  }),
  "composer.clearQuote": () => ({ kind: "composer.clearQuote" }),
};
