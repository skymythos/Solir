import { coordinationFields, coordinationMinimum, type CoordinationOverrides } from "./workbench";
import type { CoordinationIntent } from "./workbenchTools";
type CoordinationInput<K extends CoordinationIntent["kind"]> = Extract<
  CoordinationIntent,
  { kind: K }
>;
type ParseResult =
  | { readonly ok: true; readonly intent: CoordinationIntent }
  | { readonly ok: false };

function nonEmpty(id: string) {
  return typeof id === "string" && id.length > 0 && id.trim() === id;
}

function validScope(id: string) {
  return id === "" || nonEmpty(id);
}

function validOverrides(overrides: CoordinationOverrides) {
  if (!overrides || Array.isArray(overrides) || typeof overrides !== "object") return false;
  if (Object.keys(overrides).some((key) => !coordinationFields.some((field) => field === key)))
    return false;
  return coordinationFields.every((field) => {
    const value = overrides[field];
    return (
      value === undefined || (Number.isSafeInteger(value) && value >= coordinationMinimum(field))
    );
  });
}

export const COORDINATION_INTENT_PARSERS = {
  "project.coordinationRefresh": (
    intent: CoordinationInput<"project.coordinationRefresh">
  ): ParseResult => {
    if (!validScope(intent.projectId)) return { ok: false };
    return { ok: true, intent };
  },
  "project.coordinationMode": (
    intent: CoordinationInput<"project.coordinationMode">
  ): ParseResult => {
    const { projectId, expectedRevision, mode } = intent;
    if (!validScope(projectId) || !nonEmpty(expectedRevision)) return { ok: false };
    if (mode !== "automatic" && mode !== "manual" && mode !== "inherit") return { ok: false };
    return { ok: true, intent: { kind: intent.kind, projectId, expectedRevision, mode } };
  },
  "project.coordinationSave": (
    intent: CoordinationInput<"project.coordinationSave">
  ): ParseResult => {
    if (
      !validScope(intent.projectId) ||
      !nonEmpty(intent.expectedRevision) ||
      !validOverrides(intent.overrides)
    )
      return { ok: false };
    return { ok: true, intent };
  },
  "project.coordinationResolve": (
    intent: CoordinationInput<"project.coordinationResolve">
  ): ParseResult => {
    if (
      !nonEmpty(intent.projectId) ||
      !nonEmpty(intent.inspectionId) ||
      typeof intent.confirmedStopped !== "boolean"
    )
      return { ok: false };
    return { ok: true, intent };
  },
} as const;
