import type { AutomationSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { CliBrandIcon } from "../CliBrandIcon";
import { Input, Switch } from "../ui/primitives";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import type { ProjectCliOption } from "./NewProjectDialog";

export const WORKSPACE_SCOPE_VALUE = "__none__";

const SCHEDULE_OPTIONS: ReadonlyArray<{ readonly id: string; readonly key: MessageKey }> = [
  { id: "manual", key: "automation.scheduleManual" },
  { id: "@hourly", key: "automation.scheduleHourly" },
  { id: "@daily", key: "automation.scheduleDaily" },
  { id: "@weekly", key: "automation.scheduleWeekly" },
  { id: "custom", key: "automation.scheduleCustom" },
];

const PRESET_IDS = new Set(["manual", "@hourly", "@daily", "@weekly"]);

function resolveSchedulePreset(schedule: string): string {
  const val = schedule.trim();
  if (!val) return "manual";
  if (PRESET_IDS.has(val)) return val;
  return "custom";
}

function resolveCustomSchedule(schedule: string): string {
  const val = schedule.trim();
  if (!val || PRESET_IDS.has(val)) return "";
  return val;
}

export function resolveAutomationDefaults(
  editing: AutomationSummary | undefined,
  activeProjectId: string | null
) {
  if (!editing) {
    return {
      name: "",
      projectId: activeProjectId ?? WORKSPACE_SCOPE_VALUE,
      toolId: "claude",
      schedulePreset: "manual",
      customSchedule: "",
      prompt: "",
      enabled: true,
    };
  }
  return {
    name: editing.name,
    projectId: editing.projectId ?? WORKSPACE_SCOPE_VALUE,
    toolId: editing.toolId,
    schedulePreset: resolveSchedulePreset(editing.schedule),
    customSchedule: resolveCustomSchedule(editing.schedule),
    prompt: editing.prompt,
    enabled: editing.enabled,
  };
}

export function resolveScheduleValue(preset: string, custom: string): string {
  if (preset !== "custom") return preset;
  const trimmed = custom.trim();
  if (trimmed) return trimmed;
  return "manual";
}

export function resolveTargetProjectId(selected: string): string {
  if (selected === WORKSPACE_SCOPE_VALUE) return "";
  return selected;
}

export function AutomationProjectAndCliFields({
  projectId,
  toolId,
  projects,
  cliOptions,
  onProjectChange,
  onToolChange,
}: {
  readonly projectId: string;
  readonly toolId: string;
  readonly projects: readonly WorkspaceProject[];
  readonly cliOptions: readonly ProjectCliOption[];
  readonly onProjectChange: (next: string) => void;
  readonly onToolChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <span className="text-xs font-medium text-foreground">{t("automation.projectLabel")}</span>
        <Select value={projectId} onValueChange={onProjectChange}>
          <SelectTrigger className="h-8 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={WORKSPACE_SCOPE_VALUE}>{t("automation.workspaceScope")}</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <span className="text-xs font-medium text-foreground">{t("automation.cliLabel")}</span>
        <Select value={toolId} onValueChange={onToolChange}>
          <SelectTrigger className="h-8 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {cliOptions.map((opt) => (
              <SelectItem key={opt.id} value={opt.id}>
                <span className="inline-flex items-center gap-2">
                  <CliBrandIcon cliId={opt.id} className="size-3.5 shrink-0" />
                  <span>{opt.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

export function AutomationScheduleField({
  preset,
  custom,
  onPresetChange,
  onCustomChange,
}: {
  readonly preset: string;
  readonly custom: string;
  readonly onPresetChange: (next: string) => void;
  readonly onCustomChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <span className="text-xs font-medium text-foreground">{t("automation.scheduleLabel")}</span>
      <Select value={preset} onValueChange={onPresetChange}>
        <SelectTrigger className="h-8 w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SCHEDULE_OPTIONS.map((opt) => (
            <SelectItem key={opt.id} value={opt.id}>
              {t(opt.key)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {preset === "custom" && (
        <Input
          aria-label={t("automation.scheduleLabel")}
          value={custom}
          onChange={(e) => onCustomChange(e.target.value)}
          placeholder={t("automation.scheduleCustomPlaceholder")}
          className="mt-1.5 font-mono text-xs"
        />
      )}
    </div>
  );
}

export function AutomationEnabledSwitch({
  enabled,
  onChange,
}: {
  readonly enabled: boolean;
  readonly onChange: (next: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between rounded-xl border border-border/80 bg-secondary/35 px-3 py-2">
      <span className="text-xs font-medium text-foreground">{t("automation.enabledLabel")}</span>
      <Switch
        aria-label={t("automation.enabledLabel")}
        checked={enabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}
