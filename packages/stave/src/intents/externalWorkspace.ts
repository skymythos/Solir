import { PROJECT_OVERVIEW_SECTIONS } from "../types/workbench";
import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "../types/workspace";
import type { WorkspaceAppIntent } from "./workspaceTypes";
import {
  failExternalField as fail,
  optBool,
  optOneOf,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { AppIntent } from "./types";

const LAYOUT_MODES: readonly WorkspaceLayoutMode[] = ["chat", "split", "full"];
const CYCLE_DIRECTIONS: readonly ("prev" | "next")[] = ["prev", "next"];

function reqWorkspaceTab(obj: Obj, kind: string): WorkspaceTabDescriptor {
  const raw = obj.tab;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail(kind, "tab");
  }
  const t = raw as Obj;
  const order = t.order;
  if (order !== undefined && (typeof order !== "number" || !Number.isFinite(order))) {
    fail(kind, "tab.order");
  }
  let resolvedOrder = 0;
  if (typeof order === "number") {
    resolvedOrder = order;
  }
  return {
    id: reqStr(t, "id", kind),
    kind: reqStr(t, "kind", kind),
    title: reqStr(t, "title", kind),
    targetId: optStr(t, "targetId", kind),
    initialUrl: optStr(t, "initialUrl", kind),
    projectId: optStr(t, "projectId", kind),
    sessionId: optStr(t, "sessionId", kind),
    pinned: optBool(t, "pinned", kind),
    order: resolvedOrder,
    isPreview: optBool(t, "isPreview", kind),
    openerTabId: optStr(t, "openerTabId", kind),
  };
}

export type WorkspaceIntentKind = WorkspaceAppIntent["kind"];

export const EXTERNAL_WORKSPACE_PARSERS: Readonly<
  Record<WorkspaceIntentKind, (o: Obj) => AppIntent>
> = {
  "nav.openProjectOverview": (o) => ({
    kind: "nav.openProjectOverview",
    section: reqOneOf(o, "section", PROJECT_OVERVIEW_SECTIONS),
  }),
  "ui.dismissThreadTab": (o) => ({
    kind: "ui.dismissThreadTab",
    sessionId: reqStr(o, "sessionId", "ui.dismissThreadTab"),
  }),
  "workspaceTab.new": (o) => ({
    kind: "workspaceTab.new",
    afterId: optStr(o, "afterId", "workspaceTab.new"),
  }),
  "workspaceTab.rename": (o) => ({
    kind: "workspaceTab.rename",
    tabId: reqStr(o, "tabId", "workspaceTab.rename"),
    title: reqStr(o, "title", "workspaceTab.rename"),
  }),
  "workspace.recordShortcut": (o) => ({
    kind: "workspace.recordShortcut",
    id: reqStr(o, "id", "workspace.recordShortcut"),
  }),
  "workspace.resetShortcuts": () => ({ kind: "workspace.resetShortcuts" }),
  "workspace.setShortcuts": (o) => ({
    kind: "workspace.setShortcuts",
    order: reqStrArray(o, "order", "workspace.setShortcuts"),
    pins: reqStrArray(o, "pins", "workspace.setShortcuts"),
  }),
  "workspaceTab.upsert": (o) => ({
    kind: "workspaceTab.upsert",
    tab: reqWorkspaceTab(o, "workspaceTab.upsert"),
    activate: optBool(o, "activate", "workspaceTab.upsert"),
    layoutMode: optOneOf(o, "layoutMode", LAYOUT_MODES),
  }),
  "workspaceTab.closeMany": (o) => ({
    kind: "workspaceTab.closeMany",
    viewKey: reqStr(o, "viewKey", "workspaceTab.closeMany"),
    tabIds: reqStrArray(o, "tabIds", "workspaceTab.closeMany"),
  }),
  "workspaceTab.resolveFileClose": () => fail("workspaceTab.resolveFileClose", "internal"),
  "workspaceTab.close": (o) => ({
    kind: "workspaceTab.close",
    tabId: reqStr(o, "tabId", "workspaceTab.close"),
  }),
  "workspaceTab.select": (o) => ({
    kind: "workspaceTab.select",
    replaceTabId: optStr(o, "replaceTabId", "workspaceTab.select"),
    tabId: reqStr(o, "tabId", "workspaceTab.select"),
    layoutMode: optOneOf(o, "layoutMode", LAYOUT_MODES),
  }),
  "workspaceTab.reorder": (o) => ({
    kind: "workspaceTab.reorder",
    tabIds: reqStrArray(o, "tabIds", "workspaceTab.reorder"),
  }),
  "workspaceTab.setPinned": (o) => ({
    kind: "workspaceTab.setPinned",
    tabId: reqStr(o, "tabId", "workspaceTab.setPinned"),
    pinned: reqBool(o, "pinned", "workspaceTab.setPinned"),
    viewKey: optStr(o, "viewKey", "workspaceTab.setPinned"),
  }),
  "workspaceTab.promote": (o) => ({
    kind: "workspaceTab.promote",
    tabId: reqStr(o, "tabId", "workspaceTab.promote"),
  }),
  "workspaceTab.undoClose": () => ({ kind: "workspaceTab.undoClose" }),
  "workspaceTab.cycleFocus": (o) => ({
    kind: "workspaceTab.cycleFocus",
    direction: reqOneOf(o, "direction", CYCLE_DIRECTIONS),
  }),
  "workspace.setLayoutMode": (o) => ({
    kind: "workspace.setLayoutMode",
    mode: reqOneOf(o, "mode", LAYOUT_MODES),
  }),
  "workspace.cycleLayoutMode": () => ({ kind: "workspace.cycleLayoutMode" }),
  "workspace.setFullComposerCollapsed": (o) => ({
    kind: "workspace.setFullComposerCollapsed",
    collapsed: reqBool(o, "collapsed", "workspace.setFullComposerCollapsed"),
  }),
  "worktree.list": (o) => ({
    kind: "worktree.list",
    projectId: reqStr(o, "projectId", "worktree.list"),
  }),
  "worktree.create": (o) => ({
    kind: "worktree.create",
    projectId: reqStr(o, "projectId", "worktree.create"),
    name: reqStr(o, "name", "worktree.create"),
    branch: optStr(o, "branch", "worktree.create"),
    baseRef: optStr(o, "baseRef", "worktree.create"),
  }),
  "worktree.delete": (o) => ({
    kind: "worktree.delete",
    projectId: reqStr(o, "projectId", "worktree.delete"),
    worktreeId: optStr(o, "worktreeId", "worktree.delete"),
    path: optStr(o, "path", "worktree.delete"),
    force: optBool(o, "force", "worktree.delete"),
  }),
  "worktree.select": (o) => ({
    kind: "worktree.select",
    projectId: reqStr(o, "projectId", "worktree.select"),
    path: reqStr(o, "path", "worktree.select"),
  }),
  "project.refreshDiff": (o) => ({
    kind: "project.refreshDiff",
    projectId: reqStr(o, "projectId", "project.refreshDiff"),
    sessionId: optStr(o, "sessionId", "project.refreshDiff"),
  }),
  "project.readFile": (o) => {
    let line: number | undefined;
    if (typeof o.line === "number" && Number.isFinite(o.line) && o.line >= 1) {
      line = Math.floor(o.line);
    }
    return {
      kind: "project.readFile",
      projectId: optStr(o, "projectId", "project.readFile"),
      path: reqStr(o, "path", "project.readFile"),
      line,
    };
  },
  "project.loadMemory": (o) => ({
    kind: "project.loadMemory",
    projectId: reqStr(o, "projectId", "project.loadMemory"),
  }),
  "project.saveMemory": (o) => ({
    kind: "project.saveMemory",
    projectId: reqStr(o, "projectId", "project.saveMemory"),
    content: reqStr(o, "content", "project.saveMemory"),
    expectedRevision: optStr(o, "expectedRevision", "project.saveMemory"),
  }),
  "project.loadArtifacts": (o) => ({
    kind: "project.loadArtifacts",
    projectId: reqStr(o, "projectId", "project.loadArtifacts"),
  }),
  "project.readArtifact": (o) => ({
    kind: "project.readArtifact",
    projectId: reqStr(o, "projectId", "project.readArtifact"),
    path: reqStr(o, "path", "project.readArtifact"),
  }),
  "project.deleteArtifact": (o) => ({
    kind: "project.deleteArtifact",
    projectId: reqStr(o, "projectId", "project.deleteArtifact"),
    path: reqStr(o, "path", "project.deleteArtifact"),
  }),
  "project.clearSelectedArtifact": () => ({ kind: "project.clearSelectedArtifact" }),
};
