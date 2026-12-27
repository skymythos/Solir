import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { NonEmptyTrimmedString } from "./parsePrimitives";
import { workbenchLimits, parseTabReview } from "../types/workspace";
import { validShortcutId, validShortcutOrder } from "../types/workbench";
import { canonicalFilePath } from "../types/workspace";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

export function parseSetShortcuts(
  intent: IntentByKind<"workspace.setShortcuts">
): ParsedIntentResult {
  if (!validShortcutOrder(intent.order, intent.pins)) return { ok: false };
  return { ok: true, intent };
}

export function parseRecordShortcut(
  intent: IntentByKind<"workspace.recordShortcut">
): ParsedIntentResult {
  if (!validShortcutId(intent.id)) return { ok: false };
  return { ok: true, intent };
}

export function parseTabRename(intent: IntentByKind<"workspaceTab.rename">): ParsedIntentResult {
  const title = parseNonEmptyTrimmed(intent.title);
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  if (!title || title.length > workbenchLimits.tabTitle || !tabId) return { ok: false };
  return { ok: true, intent: { kind: intent.kind, tabId, title } };
}

export function parseWorkspaceTabUpsert(
  intent: IntentByKind<"workspaceTab.upsert">
): ParsedIntentResult {
  const id = parseNonEmptyTrimmed(intent.tab.id);
  const kind = parseNonEmptyTrimmed(intent.tab.kind);
  const title = parseNonEmptyTrimmed(intent.tab.title);
  if (!id || !kind || !title) return { ok: false };
  const review = parseTabReview(intent.tab, kind);
  if (!review) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "workspaceTab.upsert",
      tab: {
        ...intent.tab,
        ...review,
        id,
        kind,
        title,
        targetId: parseOptionalNonEmptyTrimmed(intent.tab.targetId),
        projectId: parseOptionalNonEmptyTrimmed(intent.tab.projectId),
        sessionId: parseOptionalNonEmptyTrimmed(intent.tab.sessionId),
        openerTabId: parseOptionalNonEmptyTrimmed(intent.tab.openerTabId),
      },
      activate: intent.activate ?? true,
      layoutMode: intent.layoutMode,
    },
  };
}

export function parseWorkspaceTabClose(
  intent: IntentByKind<"workspaceTab.close">
): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  if (!tabId) return { ok: false };
  return { ok: true, intent: { kind: "workspaceTab.close", tabId } };
}

export function parseWorkspaceTabSelect(
  intent: IntentByKind<"workspaceTab.select">
): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  if (!tabId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "workspaceTab.select",
      tabId,
      layoutMode: intent.layoutMode,
      replaceTabId: parseOptionalNonEmptyTrimmed(intent.replaceTabId),
    },
  };
}

export function parseWorkspaceTabPromote(
  intent: IntentByKind<"workspaceTab.promote">
): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  if (!tabId) return { ok: false };
  return { ok: true, intent: { kind: "workspaceTab.promote", tabId } };
}

export function parseWorkspaceTabReorder(
  intent: IntentByKind<"workspaceTab.reorder">
): ParsedIntentResult {
  const cleanIds: NonEmptyTrimmedString[] = [];
  for (const raw of intent.tabIds) {
    const id = parseNonEmptyTrimmed(raw);
    if (id) cleanIds.push(id);
  }
  return { ok: true, intent: { kind: "workspaceTab.reorder", tabIds: cleanIds } };
}

export function parseWorktreeList(intent: IntentByKind<"worktree.list">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return { ok: true, intent: { kind: "worktree.list", projectId } };
}

export function parseWorktreeCreate(intent: IntentByKind<"worktree.create">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const name = parseNonEmptyTrimmed(intent.name);
  if (!projectId || !name) {
    return { ok: false, toast: "Project and worktree name are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "worktree.create",
      projectId,
      name,
      branch: parseOptionalNonEmptyTrimmed(intent.branch),
      baseRef: parseOptionalNonEmptyTrimmed(intent.baseRef),
    },
  };
}

export function parseWorktreeDelete(intent: IntentByKind<"worktree.delete">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const worktreeId = parseOptionalNonEmptyTrimmed(intent.worktreeId);
  const path = parseOptionalNonEmptyTrimmed(intent.path);
  if (!projectId || (!worktreeId && !path)) {
    return { ok: false };
  }
  return {
    ok: true,
    intent: {
      kind: "worktree.delete",
      projectId,
      worktreeId,
      path,
      force: Boolean(intent.force),
    },
  };
}

export function parseWorktreeSelect(intent: IntentByKind<"worktree.select">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const path = parseNonEmptyTrimmed(canonicalFilePath(intent.path));
  if (!projectId || !path) return { ok: false };
  return { ok: true, intent: { kind: "worktree.select", projectId, path } };
}

export function parseProjectRefreshDiff(
  intent: IntentByKind<"project.refreshDiff">
): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "project.refreshDiff",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
    },
  };
}

function parsePositiveLine(raw: number | undefined): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const floored = Math.floor(raw);
  if (floored < 1) return undefined;
  return floored;
}

export function parseProjectReadFile(intent: IntentByKind<"project.readFile">): ParsedIntentResult {
  const path = parseNonEmptyTrimmed(canonicalFilePath(intent.path));
  if (!path) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "project.readFile",
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
      path,
      line: parsePositiveLine(intent.line),
    },
  };
}
