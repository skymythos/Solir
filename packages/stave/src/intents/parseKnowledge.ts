import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

export function parseProjectLoadMemory(
  intent: IntentByKind<"project.loadMemory">
): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return { ok: true, intent: { kind: "project.loadMemory", projectId } };
}

export function parseProjectSaveMemory(
  intent: IntentByKind<"project.saveMemory">
): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "project.saveMemory",
      projectId,
      content: intent.content,
      expectedRevision: parseOptionalNonEmptyTrimmed(intent.expectedRevision),
    },
  };
}

export function parseProjectLoadArtifacts(
  intent: IntentByKind<"project.loadArtifacts">
): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return { ok: true, intent: { kind: "project.loadArtifacts", projectId } };
}

export function parseProjectArtifact(
  intent: IntentByKind<"project.readArtifact"> | IntentByKind<"project.deleteArtifact">
): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const path = parseNonEmptyTrimmed(intent.path);
  if (!projectId || !path) return { ok: false };
  return { ok: true, intent: { kind: intent.kind, projectId, path } };
}
