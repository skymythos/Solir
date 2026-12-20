import type { StaveState } from "@solir/stave";

const PROJECTION_KEYS: ReadonlyArray<keyof StaveState> = [
  "activeTab",
  "activeSessionId",
  "sessionViewKey",
  "composerDraftNonce",
  "activeProjectId",
  "selectedCli",
  "composerSending",
  "composerReview",
  "selectedModel",
  "selectedEffort",
  "composerQuote",
  "composerAttachments",
  "composerMountedSkills",
  "composerMountedMcps",
  "themePreference",
  "resolvedLocale",
  "runtimeMode",
  "workbenchOpen",
  "activeApprovalModalId",
  "spotlightOpen",
  "employeeEditorOpen",
  "automationEditorOpen",
  "threadsBySession",
  "blockDescriptorsBySession",
  "newProjectDialogOpen",
  "browserCookieDialogOpen",
  "isStreaming",
  "streamingBySession",
  "reviewRailOpen",
  "workspaceLayoutMode",
  "workspaceTabs",
  "activeWorkspaceTabId",
  "worktreesByProjectId",
  "activeWorktreePathByProjectId",
  "unreadBySession",
  "sessions",
  "projects",
  "approvalsById",
  "diffs",
  "clis",
  "skills",
  "mcpServers",
];

export function hasProjectionRelevantChange(
  previous: StaveState | null,
  current: StaveState
): boolean {
  if (previous === null) return true;
  for (const key of PROJECTION_KEYS) {
    if (!Object.is(previous[key], current[key])) {
      return true;
    }
  }
  return false;
}
