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

export function parseProjectCreate(intent: IntentByKind<"project.create">): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  const dir = parseNonEmptyTrimmed(intent.dir);
  const coordinatorCli = parseNonEmptyTrimmed(intent.coordinatorCli);
  const managedWorkspace = intent.managedWorkspace === true;
  if (!name || !coordinatorCli || managedWorkspace === Boolean(dir)) return { ok: false };
  if (managedWorkspace && (intent.dir !== "" || intent.dirs?.length)) return { ok: false };
  const initialGoal = parseOptionalNonEmptyTrimmed(intent.initialGoal);
  return {
    ok: true,
    intent: {
      kind: "project.create",
      name,
      dir: dir ?? "",
      dirs: intent.dirs,
      coordinatorCli,
      managedWorkspace,
      initialGoal,
    },
  };
}
