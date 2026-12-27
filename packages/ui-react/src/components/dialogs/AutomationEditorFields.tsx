import type {
  AutomationSummary,
  AutomationTriggerKindName,
  WorkspaceProject,
} from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { EditorCliField, type ProjectCliOption } from "./CatalogEditor";
import { Input } from "../ui/primitives";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { normalizeTriggerKind } from "./AutomationRunHistoryDrawer";

export const WORKSPACE_SCOPE_VALUE = "__none__";

export interface AutomationDraft {
  readonly name: string;
  readonly projectId: string;
  readonly toolId: string;
  readonly triggerKind: AutomationTriggerKindName;
  readonly schedulePreset: string;
  readonly customSchedule: string;
  readonly precheckCmd: string;
  readonly maxConcurrency: string;
  readonly wakeSettleSec: string;
  readonly prompt: string;
  readonly enabled: boolean;
}

const SCHEDULE_OPTIONS: ReadonlyArray<{ readonly id: string; readonly key: MessageKey }> = [
  { id: "manual", key: "automation.scheduleManual" },
  { id: "@hourly", key: "automation.scheduleHourly" },
  { id: "@daily", key: "automation.scheduleDaily" },
  { id: "@weekly", key: "automation.scheduleWeekly" },
  { id: "custom", key: "automation.scheduleCustom" },
];

const PRESET_IDS = new Set(["manual", "@hourly", "@daily", "@weekly"]);

export const concurrencyBounds = { min: 1, max: 8, fallback: 1 } as const;
export const settleBounds = { min: 0, max: 600, fallback: 0 } as const;

export function clampInt(
  raw: string,
  bounds: { readonly min: number; readonly max: number; readonly fallback: number }
): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return bounds.fallback;
  if (parsed < bounds.min) return bounds.min;
  if (parsed > bounds.max) return bounds.max;
  return parsed;
}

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
  activeProjectId: string | null,
  defaultToolId = "claude"
): AutomationDraft {
  if (!editing) {
    return {
      name: "",
      projectId: activeProjectId ?? WORKSPACE_SCOPE_VALUE,
      toolId: defaultToolId,
      triggerKind: "manual",
      schedulePreset: "manual",
      customSchedule: "",
      precheckCmd: "",
      maxConcurrency: String(concurrencyBounds.fallback),
      wakeSettleSec: String(settleBounds.fallback),
      prompt: "",
      enabled: true,
    };
  }
  return {
    name: editing.name,
    projectId: editing.projectId ?? WORKSPACE_SCOPE_VALUE,
    toolId: editing.toolId,
    triggerKind: normalizeTriggerKind(editing.triggerKind),
    schedulePreset: resolveSchedulePreset(editing.schedule),
    customSchedule: resolveCustomSchedule(editing.schedule),
    precheckCmd: editing.precheckCmd ?? "",
    maxConcurrency: String(
      clampInt(String(editing.maxConcurrency ?? concurrencyBounds.fallback), concurrencyBounds)
    ),
    wakeSettleSec: String(
      clampInt(String(editing.wakeSettleSec ?? settleBounds.fallback), settleBounds)
    ),
    prompt: editing.prompt,
    enabled: editing.enabled,
  };
}

function NumericBoundField(props: {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly min: number;
  readonly max: number;
  readonly value: string;
  readonly onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <label htmlFor={props.id} className="text-xs font-medium text-foreground">
        {t(props.labelKey)}
      </label>
      <Input
        id={props.id}
        type="number"
        min={props.min}
        max={props.max}
        step={1}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        className="font-mono text-xs"
      />
    </div>
  );
}

export function AutomationProjectAndCliFields(props: {
  readonly draft: AutomationDraft;
  readonly projects: readonly WorkspaceProject[];
  readonly cliOptions: readonly ProjectCliOption[];
  readonly onPatch: (next: Partial<AutomationDraft>) => void;
  readonly onConnectTools: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <span className="text-xs font-medium text-foreground">{t("automation.projectLabel")}</span>
        <Select
          value={props.draft.projectId}
          onValueChange={(v) => props.onPatch({ projectId: v })}
        >
          <SelectTrigger className="h-8 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={WORKSPACE_SCOPE_VALUE}>{t("automation.workspaceScope")}</SelectItem>
            {props.projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <EditorCliField
        label={t("automation.cliLabel")}
        value={props.draft.toolId}
        onChange={(toolId) => props.onPatch({ toolId })}
        options={props.cliOptions}
        onConnectTools={props.onConnectTools}
        connectTestId="automation-connect-tools"
      />
    </div>
  );
}

export function AutomationExecutionFields(props: {
  readonly draft: AutomationDraft;
  readonly onPatch: (next: Partial<AutomationDraft>) => void;
}) {
  const { t } = useI18n();
  const { draft, onPatch } = props;
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <span className="text-xs font-medium text-foreground">{t("automation.scheduleLabel")}</span>
        <Select value={draft.schedulePreset} onValueChange={(v) => onPatch({ schedulePreset: v })}>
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
        {draft.schedulePreset === "custom" && (
          <Input
            aria-label={t("automation.scheduleLabel")}
            value={draft.customSchedule}
            onChange={(e) => onPatch({ customSchedule: e.target.value })}
            placeholder={t("automation.scheduleCustomPlaceholder")}
            className="mt-1.5 font-mono text-xs"
          />
        )}
      </div>
      <div className="space-y-1">
        <label htmlFor="auto-precheck" className="text-xs font-medium text-foreground">
          {t("automation.precheckLabel")}
        </label>
        <Input
          id="auto-precheck"
          value={draft.precheckCmd}
          onChange={(e) => onPatch({ precheckCmd: e.target.value })}
          placeholder={t("automation.precheckPlaceholder")}
          className="font-mono text-xs"
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumericBoundField
          id="auto-max-concurrency"
          labelKey="automation.concurrencyLabel"
          min={concurrencyBounds.min}
          max={concurrencyBounds.max}
          value={draft.maxConcurrency}
          onChange={(maxConcurrency) => onPatch({ maxConcurrency })}
        />
        <NumericBoundField
          id="auto-wake-settle"
          labelKey="automation.wakeSettleLabel"
          min={settleBounds.min}
          max={settleBounds.max}
          value={draft.wakeSettleSec}
          onChange={(wakeSettleSec) => onPatch({ wakeSettleSec })}
        />
      </div>
    </div>
  );
}
