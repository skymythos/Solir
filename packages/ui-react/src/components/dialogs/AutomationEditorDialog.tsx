import { useState, type FormEvent } from "react";
import type { AutomationSummary, AutomationTriggerKindName } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input, Switch, Textarea } from "../ui/primitives";
import {
  AUTOMATION_TRIGGER_LABEL_KEY,
  AUTOMATION_TRIGGER_OPTIONS,
} from "../workspace/AutomationRunHistoryDrawer";
import {
  AutomationExecutionFields,
  AutomationProjectAndCliFields,
  WORKSPACE_SCOPE_VALUE,
  clampInt,
  resolveAutomationDefaults,
  type AutomationDraft,
} from "./AutomationEditorFields";
import { resolveInitialRuntime, resolveProjectCliOptions } from "./NewProjectDialog";

function resolveAutomationTitleKey(
  editing: AutomationSummary | undefined
): "automation.dialogEditTitle" | "automation.dialogCreateTitle" {
  if (editing) return "automation.dialogEditTitle";
  return "automation.dialogCreateTitle";
}

function resolveAutomationSubmitKey(
  editing: AutomationSummary | undefined
): "automation.saveUpdate" | "automation.saveCreate" {
  if (editing) return "automation.saveUpdate";
  return "automation.saveCreate";
}

function resolveTriggerButtonClass(active: boolean): string {
  if (active) return "border-primary/60 bg-primary/15 text-primary";
  return "border-border bg-card/85 text-muted-foreground hover:bg-secondary/60 hover:text-foreground";
}

function resolveScheduleValue(preset: string, custom: string): string {
  if (preset !== "custom") return preset;
  const trimmed = custom.trim();
  if (trimmed) return trimmed;
  return "manual";
}

function resolveTargetProjectId(selected: string): string {
  if (selected === WORKSPACE_SCOPE_VALUE) return "";
  return selected;
}

function AutomationTriggerField(props: {
  readonly triggerKind: AutomationTriggerKindName;
  readonly onChange: (next: AutomationTriggerKindName) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1.5">
      <span className="text-xs font-medium text-foreground">{t("automation.triggerLabel")}</span>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {AUTOMATION_TRIGGER_OPTIONS.map((kind) => {
          const active = props.triggerKind === kind;
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={active}
              onClick={() => props.onChange(kind)}
              className={cn(
                "cursor-pointer rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors",
                resolveTriggerButtonClass(active)
              )}
            >
              {t(AUTOMATION_TRIGGER_LABEL_KEY[kind])}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AutomationEnabledSwitch(props: {
  readonly enabled: boolean;
  readonly onChange: (next: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between rounded-xl border border-border/80 bg-secondary/35 px-3 py-2">
      <span className="text-xs font-medium text-foreground">{t("automation.enabledLabel")}</span>
      <Switch
        aria-label={t("automation.enabledLabel")}
        checked={props.enabled}
        onCheckedChange={props.onChange}
      />
    </div>
  );
}

function AutomationEditorForm(props: {
  readonly editing: AutomationSummary | undefined;
  readonly onClose: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const clis = useSlice((s) => s.clis);
  const selectedCli = useSlice((s) => s.selectedCli);
  const projects = useSlice((s) => s.projects);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const cliOptions = resolveProjectCliOptions(clis, props.editing?.toolId);
  const activeProjects = projects.filter((p) => !p.archived);
  const [draft, setDraft] = useState<AutomationDraft>(() =>
    resolveAutomationDefaults(
      props.editing,
      activeProjectId,
      resolveInitialRuntime(clis, selectedCli)
    )
  );

  const patch = (next: Partial<AutomationDraft>) => {
    setDraft((prev) => ({ ...prev, ...next }));
  };

  const canSubmit = draft.name.trim().length > 0 && draft.prompt.trim().length > 0;

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit) return;
    void dispatch({
      kind: "automation.upsert",
      id: props.editing?.id,
      name: draft.name.trim(),
      projectId: resolveTargetProjectId(draft.projectId),
      toolId: draft.toolId,
      prompt: draft.prompt.trim(),
      schedule: resolveScheduleValue(draft.schedulePreset, draft.customSchedule),
      enabled: draft.enabled,
      triggerKind: draft.triggerKind,
      precheckCmd: draft.precheckCmd.trim() || undefined,
      maxConcurrency: clampInt(draft.maxConcurrency, { min: 1, max: 8, fallback: 1 }),
      wakeSettleSec: clampInt(draft.wakeSettleSec, { min: 0, max: 600, fallback: 0 }),
      triggerFilter: props.editing?.triggerFilter,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="space-y-1">
        <label htmlFor="auto-name" className="text-xs font-medium text-foreground">
          {t("automation.nameLabel")}
        </label>
        <Input
          id="auto-name"
          value={draft.name}
          onChange={(e) => patch({ name: e.target.value })}
          placeholder={t("automation.namePlaceholder")}
        />
      </div>
      <AutomationProjectAndCliFields
        draft={draft}
        projects={activeProjects}
        cliOptions={cliOptions}
        onPatch={patch}
        onConnectTools={() => {
          props.onClose();
          void dispatch({ kind: "nav.setSettingsSection", section: "isolation" });
        }}
      />
      <AutomationTriggerField
        triggerKind={draft.triggerKind}
        onChange={(triggerKind) => patch({ triggerKind })}
      />
      <AutomationExecutionFields draft={draft} onPatch={patch} />
      <div className="space-y-1">
        <label htmlFor="auto-prompt" className="text-xs font-medium text-foreground">
          {t("automation.promptLabel")}
        </label>
        <Textarea
          id="auto-prompt"
          rows={3}
          value={draft.prompt}
          onChange={(e) => patch({ prompt: e.target.value })}
          placeholder={t("automation.promptPlaceholder")}
          className="min-h-[88px] rounded-lg border border-border bg-card/85 px-2.5 py-2 text-[13px] focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      <AutomationEnabledSwitch enabled={draft.enabled} onChange={(enabled) => patch({ enabled })} />
      <DialogFooter className="pt-2">
        <Button type="button" variant="outline" onClick={props.onClose}>
          {t("automation.cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {t(resolveAutomationSubmitKey(props.editing))}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function AutomationEditorDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.automationEditorOpen);
  const editingId = useSlice((s) => s.editingAutomationId);
  const automations = useSlice((s) => s.automations);
  const editing = automations.find((item) => item.id === editingId);

  const closeDialog = () => {
    void dispatch({ kind: "ui.setAutomationEditor", open: false });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeDialog();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t(resolveAutomationTitleKey(editing))}</DialogTitle>
          <DialogDescription>{t("automation.dialogDesc")}</DialogDescription>
        </DialogHeader>
        {open && (
          <AutomationEditorForm
            key={editing?.id ?? "new"}
            editing={editing}
            onClose={closeDialog}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
