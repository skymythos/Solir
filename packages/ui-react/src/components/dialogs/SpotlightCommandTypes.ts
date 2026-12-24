import type {
  AutomationSummary,
  SandboxProfileSummary,
  SessionSearchHitSummary,
  SessionSummary,
  WorkspaceFileNode,
  WorkspaceProject,
} from "@solir/protocol";
import type { WorkspaceTabDescriptor, SettingsSection, StaveState } from "@solir/stave";
import type { MessageKey, TranslateFn } from "../../i18n";

export type SpotlightGroupId =
  | "vault"
  | "projects"
  | "sessions"
  | "files"
  | "tabs"
  | "hostApps"
  | "settings"
  | "profiles"
  | "automations"
  | "actions"
  | "ask";

export type SpotlightIconKind =
  | "vault"
  | "project"
  | "session"
  | "file"
  | "tab"
  | "ide"
  | "settings"
  | "profile"
  | "automation"
  | "action"
  | "ask";

export type SpotlightAction =
  | { readonly kind: "project.select"; readonly projectId: string }
  | { readonly kind: "session.hit"; readonly hit: SessionSearchHitSummary; readonly query: string }
  | { readonly kind: "session.select"; readonly sessionId: string }
  | { readonly kind: "file.open"; readonly projectId: string | undefined; readonly path: string }
  | { readonly kind: "workspaceTab.select"; readonly tabId: string }
  | { readonly kind: "settings.section"; readonly section: SettingsSection }
  | { readonly kind: "sandbox.profile"; readonly profileId: string }
  | { readonly kind: "automation.run"; readonly automationId: string }
  | { readonly kind: "host.open"; readonly path: string; readonly app?: string }
  | { readonly kind: "action.newChat" }
  | { readonly kind: "action.openSideChat" }
  | { readonly kind: "action.focusSideChat"; readonly tabId: string }
  | { readonly kind: "action.toggleChatFocus" }
  | { readonly kind: "action.openDiff" }
  | { readonly kind: "action.openCleanup" }
  | { readonly kind: "action.newEmployee" }
  | { readonly kind: "action.newAutomation" }
  | { readonly kind: "action.openSettings" }
  | { readonly kind: "chat.ask"; readonly prompt: string };

export interface SpotlightItem {
  readonly id: string;
  readonly group: SpotlightGroupId;
  readonly icon: SpotlightIconKind;
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly keywords: readonly string[];
  readonly action: SpotlightAction;
  readonly alwaysInclude?: boolean;
}

export interface SpotlightGroup {
  readonly id: SpotlightGroupId;
  readonly labelKey: MessageKey;
  readonly items: readonly SpotlightItem[];
}

export interface SpotlightModelInput {
  readonly query: string;
  readonly activeProjectId: string | null;
  readonly activeSessionId?: string;
  readonly activeWorkspaceTabId?: string;
  readonly projects: readonly WorkspaceProject[];
  readonly sessions: readonly SessionSummary[];
  readonly sessionSearchHits: readonly SessionSearchHitSummary[];
  readonly files: readonly WorkspaceFileNode[];
  readonly workspaceTabs: readonly WorkspaceTabDescriptor[];
  readonly sandboxProfiles: readonly SandboxProfileSummary[];
  readonly activeSandboxProfileId: string;
  readonly automations: readonly AutomationSummary[];
  readonly hostApps: StaveState["hostApps"];
  readonly t: TranslateFn;
}
