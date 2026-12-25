import { useState, type FormEvent } from "react";
import type { EmployeeSummary } from "@solir/protocol";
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
  ProjectCliSelect,
  resolveInitialRuntime,
  resolveProjectCliOptions,
  type ProjectCliOption,
} from "./NewProjectDialog";

function resolveTitleKey(
  editing: EmployeeSummary | undefined
): "agents.dialogEditTitle" | "agents.dialogCreateTitle" {
  if (editing) return "agents.dialogEditTitle";
  return "agents.dialogCreateTitle";
}

function resolveSubmitKey(
  editing: EmployeeSummary | undefined
): "agents.saveUpdate" | "agents.saveCreate" {
  if (editing) return "agents.saveUpdate";
  return "agents.saveCreate";
}

function resolveEmployeeDefaults(editing: EmployeeSummary | undefined, defaultModelId: string) {
  if (!editing) {
    return {
      name: "",
      role: "",
      description: "",
      defaultModelId,
      systemPrompt: "",
    };
  }
  return {
    name: editing.name,
    role: editing.role,
    description: editing.description,
    defaultModelId: editing.defaultModelId,
    systemPrompt: editing.systemPrompt ?? "",
  };
}

function EmployeeCliField({
  value,
  options,
  onChange,
  onConnectTools,
}: {
  readonly value: string;
  readonly options: readonly ProjectCliOption[];
  readonly onChange: (next: string) => void;
  readonly onConnectTools: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <span className="text-xs font-medium text-foreground">{t("agents.cliLabel")}</span>
      <ProjectCliSelect
        value={value}
        options={options}
        onSelect={onChange}
        onConnectTools={onConnectTools}
        className="h-8 w-full justify-start"
        connectTestId="employee-connect-tools"
      />
    </div>
  );
}

interface EmployeeEditorFormProps {
  readonly editing: EmployeeSummary | undefined;
  readonly onClose: () => void;
  readonly onConnectTools: () => void;
}

function EmployeePromptField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <label htmlFor="emp-prompt" className="text-xs font-medium text-foreground">
        {t("agents.systemPromptLabel")}
      </label>
      <Textarea
        id="emp-prompt"
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("agents.systemPromptPlaceholder")}
        className="min-h-[84px] rounded-lg border border-border bg-card/85 px-2.5 py-2 text-[13px] focus-visible:ring-2 focus-visible:ring-ring"
      />
    </div>
  );
}

function EmployeeEditorForm({ editing, onClose, onConnectTools }: EmployeeEditorFormProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const clis = useSlice((s) => s.clis);
  const selectedCli = useSlice((s) => s.selectedCli);
  const cliOptions = resolveProjectCliOptions(clis, editing?.defaultModelId);
  const init = resolveEmployeeDefaults(editing, resolveInitialRuntime(clis, selectedCli));

  const [name, setName] = useState(init.name);
  const [role, setRole] = useState(init.role);
  const [description, setDescription] = useState(init.description);
  const [defaultModelId, setDefaultModelId] = useState(init.defaultModelId);
  const [systemPrompt, setSystemPrompt] = useState(init.systemPrompt);

  const canSubmit = name.trim().length > 0;

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit) return;
    void dispatch({
      kind: "profile.upsert",
      id: editing?.id,
      name: name.trim(),
      role: role.trim(),
      description: description.trim(),
      defaultModelId,
      systemPrompt: systemPrompt.trim(),
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="space-y-1">
        <label htmlFor="emp-name" className="text-xs font-medium text-foreground">
          {t("agents.nameLabel")}
        </label>
        <Input
          id="emp-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("agents.namePlaceholder")}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="emp-role" className="text-xs font-medium text-foreground">
          {t("agents.roleLabel")}
        </label>
        <Input
          id="emp-role"
          value={role}
          onChange={(e) => setRole(e.target.value)}
          placeholder={t("agents.rolePlaceholder")}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="emp-desc" className="text-xs font-medium text-foreground">
          {t("agents.descLabel")}
        </label>
        <Input
          id="emp-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("agents.descPlaceholder")}
        />
      </div>
      <EmployeeCliField
        value={defaultModelId}
        options={cliOptions}
        onChange={setDefaultModelId}
        onConnectTools={onConnectTools}
      />
      <EmployeePromptField value={systemPrompt} onChange={setSystemPrompt} />
      <DialogFooter className="pt-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t("agents.cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {t(resolveSubmitKey(editing))}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EmployeeEditorDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.employeeEditorOpen);
  const editingId = useSlice((s) => s.editingEmployeeId);
  const employees = useSlice((s) => s.employees);
  const editing = employees.find((emp) => emp.id === editingId);

  const closeDialog = () => {
    void dispatch({ kind: "ui.setEmployeeEditor", open: false });
  };
  const openIsolationSettings = () => {
    closeDialog();
    void dispatch({ kind: "nav.setSettingsSection", section: "isolation" });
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
          <DialogTitle>{t(resolveTitleKey(editing))}</DialogTitle>
          <DialogDescription>{t("agents.dialogDesc")}</DialogDescription>
        </DialogHeader>
        {open && (
          <EmployeeEditorForm
            key={editing?.id ?? "new"}
            editing={editing}
            onClose={closeDialog}
            onConnectTools={openIsolationSettings}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
