import { useState, type FormEvent } from "react";
import type { EmployeeSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon } from "../CliBrandIcon";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { resolveProjectCliOptions, type ProjectCliOption } from "./NewProjectDialog";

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

function resolveEmployeeDefaults(editing: EmployeeSummary | undefined) {
  if (!editing) {
    return {
      name: "",
      role: "",
      description: "",
      defaultModelId: "claude",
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
}: {
  readonly value: string;
  readonly options: readonly ProjectCliOption[];
  readonly onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <span className="text-xs font-medium text-foreground">{t("agents.cliLabel")}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-8 w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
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
  );
}

function EmployeeEditorForm({
  editing,
  onClose,
}: {
  readonly editing: EmployeeSummary | undefined;
  readonly onClose: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const clis = useSlice((s) => s.clis);
  const cliOptions = resolveProjectCliOptions(clis);
  const init = resolveEmployeeDefaults(editing);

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
      <EmployeeCliField value={defaultModelId} options={cliOptions} onChange={setDefaultModelId} />
      <div className="space-y-1">
        <label htmlFor="emp-prompt" className="text-xs font-medium text-foreground">
          {t("agents.systemPromptLabel")}
        </label>
        <Textarea
          id="emp-prompt"
          rows={3}
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          placeholder={t("agents.systemPromptPlaceholder")}
          className="min-h-[84px] rounded-lg border border-border bg-card/85 px-2.5 py-2 text-[13px] focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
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
          <EmployeeEditorForm key={editing?.id ?? "new"} editing={editing} onClose={closeDialog} />
        )}
      </DialogContent>
    </Dialog>
  );
}
