import { searchLimits } from "../../lib/searchLimits";
import { sideChatActions } from "./sideChatActions";
import type { WorkspaceProject } from "@solir/protocol";
import type { StaveState } from "@solir/stave";
import type { TranslateFn } from "../../i18n";
import { SETTINGS_SEARCH_INDEX, SETTINGS_SECTION_LABEL_KEY } from "../../lib/settingsSearchIndex";
import type { SpotlightItem, SpotlightModelInput } from "./SpotlightCommandTypes";

export type {
  SpotlightAction,
  SpotlightGroup,
  SpotlightGroupId,
  SpotlightIconKind,
  SpotlightItem,
  SpotlightModelInput,
} from "./SpotlightCommandTypes";

function resolveActiveProjectDir(
  projects: readonly WorkspaceProject[],
  activeProjectId: string | null
): string {
  const byId = projects.find((p) => p.id === activeProjectId);
  if (byId?.dir) return byId.dir;
  const firstActive = projects.find((p) => !p.archived && p.dir);
  return firstActive?.dir ?? "";
}

function buildQuickActionItems(t: TranslateFn): readonly SpotlightItem[] {
  return [
    {
      id: "action-new-chat",
      group: "actions",
      icon: "action",
      title: t("spotlight.newQuickChat"),
      keywords: ["new", "chat", "session", "quick"],
      action: { kind: "action.newChat" },
    },
    {
      id: "action-open-diff",
      group: "actions",
      icon: "action",
      title: t("spotlight.openDiff"),
      keywords: ["diff", "changes", "git", "review"],
      action: { kind: "action.openDiff" },
    },
    {
      id: "action-open-cleanup",
      group: "actions",
      icon: "action",
      title: t("spotlight.openCleanup"),
      keywords: ["storage", "cleanup", "disk", "cache", "archive", "zstd"],
      action: { kind: "action.openCleanup" },
    },
    {
      id: "action-new-employee",
      group: "actions",
      icon: "action",
      title: t("spotlight.newEmployee"),
      keywords: ["agent", "employee", "assistant", "profile"],
      action: { kind: "action.newEmployee" },
    },
    {
      id: "action-new-automation",
      group: "actions",
      icon: "action",
      title: t("spotlight.newAutomation"),
      keywords: ["automation", "cron", "schedule", "workflow"],
      action: { kind: "action.newAutomation" },
    },
    {
      id: "action-open-settings",
      group: "actions",
      icon: "settings",
      title: t("spotlight.openSettings"),
      keywords: ["settings", "preferences", "config"],
      action: { kind: "action.openSettings" },
    },
  ];
}

function buildHostAppItems(
  hostApps: StaveState["hostApps"],
  activeProjectDir: string,
  t: TranslateFn
): readonly SpotlightItem[] {
  if (!activeProjectDir) return [];
  const installed = hostApps.filter((app) => app.installed);
  if (installed.length === 0) {
    return [
      {
        id: "host-default",
        group: "hostApps",
        icon: "ide",
        title: t("spotlight.openInDefault"),
        subtitle: activeProjectDir,
        keywords: ["open", "finder", "folder", "host", "ide"],
        action: { kind: "host.open", path: activeProjectDir },
      },
    ];
  }
  return installed.map((app) => ({
    id: `host-${app.id}`,
    group: "hostApps",
    icon: "ide",
    title: t("spotlight.openInApp", { app: app.name }),
    subtitle: activeProjectDir,
    badge: app.category,
    keywords: ["open", "ide", "editor", "host", app.id, app.name, app.category],
    action: { kind: "host.open", path: activeProjectDir, app: app.id },
  }));
}

function buildProjectAndSessionItems(input: SpotlightModelInput): readonly SpotlightItem[] {
  const items: SpotlightItem[] = [];
  for (const project of input.projects) {
    if (project.archived) continue;
    items.push({
      id: `project-${project.id}`,
      group: "projects",
      icon: "project",
      title: project.name,
      subtitle: project.dir,
      badge: project.branch,
      keywords: ["project", project.dir, project.branch],
      action: { kind: "project.select", projectId: project.id },
    });
  }
  for (const session of input.sessions) {
    if (session.archived) continue;
    items.push({
      id: `session-${session.id}`,
      group: "sessions",
      icon: "session",
      title: session.title,
      subtitle: session.branch || session.updatedAt,
      badge: (session.sideChat && input.t("tabs.sideChat")) || session.cli,
      keywords: ["session", "chat", "thread", session.cli, session.branch ?? ""],
      action: { kind: "session.select", sessionId: session.id },
    });
  }
  return items;
}

function buildFileTabSettingItems(input: SpotlightModelInput): readonly SpotlightItem[] {
  const items: SpotlightItem[] = [];
  for (const file of input.files) {
    if (file.kind !== "file") continue;
    items.push({
      id: `file-${file.path}`,
      group: "files",
      icon: "file",
      title: file.name,
      subtitle: file.path,
      badge: file.language,
      keywords: ["file", file.path, file.language ?? ""],
      action: { kind: "file.open", projectId: input.activeProjectId ?? undefined, path: file.path },
    });
  }
  for (const tab of input.workspaceTabs) {
    items.push({
      id: `tab-${tab.id}`,
      group: "tabs",
      icon: "tab",
      title: tab.title || tab.kind,
      subtitle: tab.kind,
      keywords: ["tab", "workbench", tab.kind],
      action: { kind: "workspaceTab.select", tabId: tab.id },
    });
  }
  for (const entry of SETTINGS_SEARCH_INDEX) {
    items.push({
      id: `setting-${entry.id}`,
      group: "settings",
      icon: "settings",
      title: input.t(entry.titleKey),
      subtitle: input.t(SETTINGS_SECTION_LABEL_KEY[entry.section]),
      keywords: ["settings", entry.section, ...entry.keywords],
      action: { kind: "settings.section", section: entry.section },
    });
  }
  return items;
}

function buildSecondaryItems(input: SpotlightModelInput): readonly SpotlightItem[] {
  const trimmed = input.query.trim();
  const items: SpotlightItem[] = [];
  if (trimmed.length >= searchLimits.minimumChars) {
    for (const hit of input.sessionSearchHits) {
      items.push({
        id: `vault-${hit.sessionId}`,
        group: "vault",
        icon: "vault",
        title: hit.title || hit.sessionId,
        subtitle: hit.snippet,
        badge: hit.cli,
        keywords: ["vault", "history", hit.cli, hit.snippet],
        action: { kind: "session.hit", hit, query: trimmed },
        alwaysInclude: true,
      });
    }
  }
  for (const profile of input.sandboxProfiles) {
    let badge: string | undefined;
    if (profile.id === input.activeSandboxProfileId)
      badge = input.t("spotlight.activeProfileBadge");
    items.push({
      id: `profile-${profile.id}`,
      group: "profiles",
      icon: "profile",
      title: profile.name,
      subtitle: profile.emailHint || profile.homePath,
      badge,
      keywords: ["profile", "account", "sandbox", profile.emailHint ?? ""],
      action: { kind: "sandbox.profile", profileId: profile.id },
    });
  }
  for (const auto of input.automations) {
    items.push({
      id: `automation-${auto.id}`,
      group: "automations",
      icon: "automation",
      title: auto.name,
      subtitle: auto.schedule,
      badge: auto.toolId,
      keywords: ["automation", "run", auto.toolId, auto.prompt],
      action: { kind: "automation.run", automationId: auto.id },
    });
  }
  if (trimmed.length > 0) {
    items.push({
      id: "ask-active-agent",
      group: "ask",
      icon: "ask",
      title: input.t("spotlight.askAgent", { query: trimmed }),
      keywords: [],
      action: { kind: "chat.ask", prompt: trimmed },
      alwaysInclude: true,
    });
  }
  return items;
}

export function collectSpotlightCandidates(input: SpotlightModelInput): readonly SpotlightItem[] {
  const activeProjectDir = resolveActiveProjectDir(input.projects, input.activeProjectId);
  return [
    ...buildQuickActionItems(input.t),
    ...sideChatActions(input),
    ...buildHostAppItems(input.hostApps, activeProjectDir, input.t),
    ...buildProjectAndSessionItems(input),
    ...buildFileTabSettingItems(input),
    ...buildSecondaryItems(input),
  ];
}
