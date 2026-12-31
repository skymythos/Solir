const maximumResourceId = 256;

export const PROJECT_OVERVIEW_SECTIONS = ["threads", "memory", "artifacts", "dag"] as const;
export type ProjectOverviewSection = (typeof PROJECT_OVERVIEW_SECTIONS)[number];
export type PrimaryTab = "chat" | "automation" | "employees" | "market" | "settings";
export const WORKBENCH_TABS = [
  "sources",
  "outputs",
  "processes",
  "pull-request",
  "files",
  "diff",
  "tasks",
  "p2p",
  "terminal",
  "browser",
  "threads",
  "sidechat",
  "app-resource",
  "source-tree",
  "mcp",
  "plugin",
] as const;
export type WorkbenchTab = (typeof WORKBENCH_TABS)[number];

export function parseWorkbenchTab(value: unknown): WorkbenchTab | null {
  return WORKBENCH_TABS.find((kind) => kind === value) ?? null;
}

export type SettingsSection =
  | "maas"
  | "appearance"
  | "projects"
  | "navigation"
  | "isolation"
  | "archive"
  | "audit"
  | "hooks"
  | "p2p"
  | "connector";
export type SidebarEnvFilter = "all" | "local" | "remote";

export const coordinationFields = [
  "suggestions",
  "starts",
  "concurrency",
  "waves",
  "repairs",
] as const;
export type CoordinationField = (typeof coordinationFields)[number];
export type CoordinationOverrides = Readonly<Partial<Record<CoordinationField, number>>>;

export function coordinationMinimum(field: CoordinationField) {
  if (field === "repairs") return 0;
  return 1;
}

export const MAX_TOOLS = 128;
export function validShortcutId(id: unknown): id is string {
  if (typeof id !== "string" || id.length > maximumResourceId) return false;
  return (id !== "plugin" && parseWorkbenchTab(id) !== null) || /^plugin:[^:\s]+:[^:\s]+$/.test(id);
}

function validIds(ids: unknown): ids is readonly string[] {
  return (
    Array.isArray(ids) &&
    ids.length <= MAX_TOOLS &&
    ids.every(validShortcutId) &&
    new Set(ids).size === ids.length
  );
}

export function validShortcutOrder(order: unknown, pins: unknown) {
  return validIds(order) && validIds(pins) && pins.every((id) => order.includes(id));
}
