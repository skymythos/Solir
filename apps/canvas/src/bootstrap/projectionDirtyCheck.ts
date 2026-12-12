import type { StaveState } from "@solir/stave";

const PROJECTION_KEYS: ReadonlyArray<keyof StaveState> = [
  "activeTab",
  "activeSessionId",
  "activeProjectId",
  "selectedCli",
  "cliLockedBySession",
  "selectedModel",
  "selectedEffort",
  "composerQuote",
  "composerAttachments",
  "composerMountedSkills",
  "composerMountedMcps",
  "themePreference",
  "resolvedLocale",
  "runtimeMode",
  "sidebarOpenDesktop",
  "workbenchOpen",
  "workbenchTab",
  "sideChatOpen",
  "activeApprovalModalId",
  "spotlightOpen",
  "newProjectDialogOpen",
  "browserCookieDialogOpen",
  "isStreaming",
  "streamingBySession",
  "adeMode",
  "activeDestination",
  "pinnedDestinations",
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
  "sideChatBlocks",
  "browserAnnotations",
  "browserAnnotationMode",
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
