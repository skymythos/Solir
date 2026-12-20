// @solir/stave Intents — Exhaustive Compile-Time AppIntent Union (INV-04, INV-05, INV-09)
import type { JsonObject } from "../types/json";
import type { PrimaryTab, SettingsSection, WorkbenchTab } from "../state/store";
import type { AccountUpdaterAppIntent } from "./accountUpdaterTypes";
import type { WorkspaceAppIntent } from "./workspaceTypes";
import type { A2uiAppIntent } from "./a2uiTypes";
import type { ConnectorAppIntent } from "./connectorTypes";
import type { ExtensibilityAppIntent } from "./extensibilityTypes";
import type { MaasAppIntent } from "./maasTypes";
import type { OrchestrationAppIntent } from "./orchestrationTypes";
import type { BrowserAppIntent, PtyAppIntent } from "./ptyBrowserTypes";
import type { RemoteAppIntent } from "./remoteTypes";
import type { SessionRevertAppIntent } from "./sessionRevertTypes";
import type { StorageHostAppIntent } from "./storageHostTypes";
import type { WorkspaceCatalogAppIntent, ComposerAppIntent } from "./workspaceCatalogTypes";
import type { WorkspaceOpsAppIntent } from "./workspaceOpsTypes";
import type { ThemePreference, ViewportClass } from "@solir/native-spec";
import type { LocalePreference } from "@solir/i18n";
import type {
  ExecutionEnvironmentName,
  GrantScopeName,
  PathAccessName,
  PermissionModeName,
  ToolInstallOption,
} from "@solir/protocol";

export type AppIntent =
  | ({ readonly kind: "project.inspect"; readonly dir: string } & JsonObject)
  | ({
      readonly kind: "composer.setMode";
      readonly mode: "read" | "write" | "discuss" | "coordinate";
    } & JsonObject)
  | ({ readonly kind: "composer.setRole"; readonly agentProfileId: string } & JsonObject)
  | ({ readonly kind: "composer.cancelSend"; readonly id: string } & JsonObject)
  | ({
      readonly kind: "composer.confirmSend";
      readonly id: string;
      readonly handoff: string;
      readonly baseline: "head" | "current";
      readonly untracked: readonly string[];
    } & JsonObject)
  | ({ readonly kind: "session.bootstrap" } & JsonObject)
  | ({
      readonly kind: "session.select";
      readonly sessionId: string;
      readonly fromPinned?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "session.create";
      readonly title?: string;
      readonly cli?: string;
      readonly projectId?: string;
      readonly agentProfileId?: string;
      readonly parentSessionId?: string;
      readonly useWorktree?: boolean;
      readonly executionEnv?: ExecutionEnvironmentName;
      readonly clusterId?: string;
    } & JsonObject)
  | ({ readonly kind: "session.delete"; readonly sessionId: string } & JsonObject)
  | ({
      readonly kind: "session.purgeArchived";
      readonly sessionIds?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "session.mergeVerified";
      readonly sessionId: string;
      readonly commit: string;
    } & JsonObject)
  | ({
      readonly kind: "session.setArchived";
      readonly sessionId: string;
      readonly archived: boolean;
    } & JsonObject)
  | ({ readonly kind: "session.stop"; readonly sessionId: string } & JsonObject)
  | ({
      readonly kind: "chat.send";
      readonly verifyScriptSha256?: string;
      readonly isolated?: boolean;
      readonly sessionId: string;
      readonly prompt: string;
      readonly cli: string;
      readonly model?: string;
      readonly effort?: string;
      readonly attachments?: readonly string[];
      readonly mountedSkills?: readonly string[];
      readonly mountedMcps?: readonly string[];
      readonly idempotencyKey: string;
    } & JsonObject)
  | ({ readonly kind: "chat.stop" } & JsonObject)
  | ({
      readonly kind: "sidechat.send";
      readonly prompt: string;
      readonly idempotencyKey: string;
    } & JsonObject)
  | ({ readonly kind: "block.toggleCollapse"; readonly blockId: string } & JsonObject)
  | ({
      readonly kind: "block.toggleBookmark";
      readonly sessionId: string;
      readonly blockId: string;
    } & JsonObject)
  | ({ readonly kind: "nav.setTab"; readonly tab: PrimaryTab } & JsonObject)
  | ({ readonly kind: "nav.setSettingsSection"; readonly section: SettingsSection } & JsonObject)
  | ({ readonly kind: "nav.setSearch"; readonly query: string } & JsonObject)
  | ({ readonly kind: "nav.setCli"; readonly cli: string } & JsonObject)
  | ({ readonly kind: "nav.setModel"; readonly model: string } & JsonObject)
  | ({ readonly kind: "nav.setEffort"; readonly effort: string } & JsonObject)
  | ComposerAppIntent
  | ({
      readonly kind: "ui.setPanelWidth";
      readonly side: "left" | "right";
      readonly width: number;
    } & JsonObject)
  | ({ readonly kind: "ui.toggleSidebar" } & JsonObject)
  | ({ readonly kind: "ui.setMobileDrawer"; readonly open: boolean } & JsonObject)
  | ({ readonly kind: "ui.toggleWorkbench"; readonly tab?: WorkbenchTab } & JsonObject)
  | ({ readonly kind: "ui.setWorkbenchTab"; readonly tab: WorkbenchTab } & JsonObject)
  | ({ readonly kind: "ui.toggleSideChat"; readonly quote?: string } & JsonObject)
  | ({ readonly kind: "ui.setSpotlight"; readonly open: boolean } & JsonObject)
  | ({ readonly kind: "ui.setNewProjectDialog"; readonly open: boolean } & JsonObject)
  | ({ readonly kind: "ui.setReviewRailOpen"; readonly open: boolean } & JsonObject)
  | ({ readonly kind: "ui.setTheme"; readonly preference: ThemePreference } & JsonObject)
  | ({ readonly kind: "ui.setLocale"; readonly preference: LocalePreference } & JsonObject)
  | ({ readonly kind: "ui.setViewportClass"; readonly viewportClass: ViewportClass } & JsonObject)
  | ({ readonly kind: "ui.clearToast" } & JsonObject)
  | ({
      readonly kind: "project.setDraft";
      readonly name?: string;
      readonly dir?: string;
    } & JsonObject)
  | ({ readonly kind: "project.addDraftDir"; readonly dir: string } & JsonObject)
  | ({ readonly kind: "project.removeDraftDir"; readonly dir: string } & JsonObject)
  | ({ readonly kind: "project.pickDirectory" } & JsonObject)
  | ({ readonly kind: "project.select"; readonly projectId: string | null } & JsonObject)
  | ({
      readonly kind: "project.create";
      readonly name: string;
      readonly dir: string;
      readonly dirs?: readonly string[];
      readonly coordinatorCli: string;
    } & JsonObject)
  | ({
      readonly kind: "project.setArchived";
      readonly projectId: string;
      readonly archived: boolean;
    } & JsonObject)
  | ({ readonly kind: "project.delete"; readonly projectId: string } & JsonObject)
  | ({ readonly kind: "approval.openModal"; readonly approvalId: string | null } & JsonObject)
  | ({
      readonly kind: "approval.resolve";
      readonly approvalId: string;
      readonly decision: "approved" | "rejected";
      readonly actor: string;
      readonly comment?: string;
      readonly idempotencyKey: string;
    } & JsonObject)
  | ({ readonly kind: "sandbox.moveRoot"; readonly newRootPath: string } & JsonObject)
  | ({
      readonly kind: "sandbox.setDiscovery";
      readonly allowPathScan: boolean;
      readonly allowAuthCheck: boolean;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.grantPath";
      readonly path: string;
      readonly access: PathAccessName;
      readonly scope: GrantScopeName;
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.revokePath";
      readonly path: string;
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.allowDomain";
      readonly host: string;
      readonly scope: GrantScopeName;
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.removeDomain";
      readonly host: string;
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.importAuth";
      readonly toolId: string;
      readonly profileId?: string;
    } & JsonObject)
  | ({ readonly kind: "sandbox.setComputerUse"; readonly enabled: boolean } & JsonObject)
  | ({ readonly kind: "computerUse.refreshStatus" } & JsonObject)
  | ({ readonly kind: "computerUse.requestPermissions" } & JsonObject)
  | ({ readonly kind: "tools.scan"; readonly includeAuthCheck?: boolean } & JsonObject)
  | ({
      readonly kind: "tools.setPath";
      readonly toolId: string;
      readonly customPath: string;
    } & JsonObject)
  | ({
      readonly kind: "tools.install";
      readonly toolId: string;
      readonly method?: ToolInstallOption["kind"];
    } & JsonObject)
  | ({ readonly kind: "tools.upgrade"; readonly toolId: string } & JsonObject)
  | ({
      readonly kind: "settings.setPermissionMode";
      readonly mode: Exclude<PermissionModeName, "auto">;
    } & JsonObject)
  | ({
      readonly kind: "secrets.check";
      readonly keys: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "secrets.set";
      readonly key: string;
      readonly value: string;
    } & JsonObject)
  | ({
      readonly kind: "secrets.delete";
      readonly key: string;
    } & JsonObject)
  | ({
      readonly kind: "sandbox.pickAndGrantPath";
      readonly access: PathAccessName;
      readonly scope: GrantScopeName;
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "workspace.openInHost";
      readonly path: string;
      readonly app?: string;
    } & JsonObject)
  | ({ readonly kind: "workspace.refreshDiff" } & JsonObject)
  | ({
      readonly kind: "ui.copyText";
      readonly text: string;
      readonly label?: string;
    } & JsonObject)
  | ({
      readonly kind: "ui.notify";
      readonly title: string;
      readonly body: string;
    } & JsonObject)
  | ({
      readonly kind: "cache.evict";
      readonly handle: string;
    } & JsonObject)
  | MaasAppIntent
  | PtyAppIntent
  | BrowserAppIntent
  | WorkspaceAppIntent
  | A2uiAppIntent
  | WorkspaceCatalogAppIntent
  | ConnectorAppIntent
  | OrchestrationAppIntent
  | ExtensibilityAppIntent
  | RemoteAppIntent
  | SessionRevertAppIntent
  | AccountUpdaterAppIntent
  | StorageHostAppIntent
  | WorkspaceOpsAppIntent;

export type IntentByKind<K extends AppIntent["kind"]> = Extract<AppIntent, { kind: K }>;
