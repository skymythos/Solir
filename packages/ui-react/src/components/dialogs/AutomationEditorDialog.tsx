import { useState, type FormEvent } from "react";
import type { AutomationSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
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
import { Input, Textarea } from "../ui/primitives";
import {
  AutomationEnabledSwitch,
  AutomationProjectAndCliFields,
  AutomationScheduleField,
  resolveAutomationDefaults,
  resolveScheduleValue,
  resolveTargetProjectId,
} from "./AutomationEditorFields";
import { resolveProjectCliOptions } from "./NewProjectDialog";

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

function AutomationEditorForm({
  editing,
  onClose,
}: {
  readonly editing: AutomationSummary | undefined;
  readonly onClose: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const clis = useSlice((s) => s.clis);
  const projects = useSlice((s) => s.projects);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const cliOptions = resolveProjectCliOptions(clis);
  const activeProjects = projects.filter((p) => !p.archived);
  const init = resolveAutomationDefaults(editing, activeProjectId);

  const [name, setName] = useState(init.name);
  const [projectId, setProjectId] = useState(init.projectId);
  const [toolId, setToolId] = useState(init.toolId);
  const [schedulePreset, setSchedulePreset] = useState(init.schedulePreset);
  const [customSchedule, setCustomSchedule] = useState(init.customSchedule);
  const [prompt, setPrompt] = useState(init.prompt);
  const [enabled, setEnabled] = useState(init.enabled);

  const canSubmit = name.trim().length > 0 && prompt.trim().length > 0;

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit) return;
    void dispatch({
      kind: "automation.upsert",
      id: editing?.id,
      name: name.trim(),
      projectId: resolveTargetProjectId(projectId),
      toolId,
      prompt: prompt.trim(),
      schedule: resolveScheduleValue(schedulePreset, customSchedule),
      enabled,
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
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("automation.namePlaceholder")}
        />
      </div>
      <AutomationProjectAndCliFields
        projectId={projectId}
        toolId={toolId}
        projects={activeProjects}
        cliOptions={cliOptions}
        onProjectChange={setProjectId}
        onToolChange={setToolId}
      />
      <AutomationScheduleField
        preset={schedulePreset}
        custom={customSchedule}
        onPresetChange={setSchedulePreset}
        onCustomChange={setCustomSchedule}
      />
      <div className="space-y-1">
        <label htmlFor="auto-prompt" className="text-xs font-medium text-foreground">
          {t("automation.promptLabel")}
        </label>
        <Textarea
          id="auto-prompt"
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t("automation.promptPlaceholder")}
          className="min-h-[88px] rounded-lg border border-border bg-card/85 px-2.5 py-2 text-[13px] focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      <AutomationEnabledSwitch enabled={enabled} onChange={setEnabled} />
      <DialogFooter className="pt-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t("automation.cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {t(resolveAutomationSubmitKey(editing))}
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
      <DialogContent>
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
