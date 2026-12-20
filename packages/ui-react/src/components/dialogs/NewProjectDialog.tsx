import { useState, type FormEvent } from "react";
import { FolderOpen, FolderGit2 } from "lucide-react";
import type { CLIRuntimeInfo } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon } from "../CliBrandIcon";
import { runtimeOptions } from "../ThreadControls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

export interface ProjectCliOption {
  readonly id: string;
  readonly name: string;
}
function resolveInitialRuntime(clis: readonly CLIRuntimeInfo[], selected: string) {
  const available = runtimeOptions(clis).filter((o) => o.available);
  return available.find((o) => o.id === selected)?.id || available[0]?.id || "claude";
}
export function resolveProjectCliOptions(
  clis: readonly CLIRuntimeInfo[]
): readonly ProjectCliOption[] {
  return runtimeOptions(clis).map(({ id, name }) => ({ id, name }));
}

function ProjectDirectory({ draft }: { readonly draft: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const supportsPicker = useSlice((s) => s.capabilities.supportsFilePicker);
  return (
    <div className="space-y-1.5">
      <label htmlFor="proj-dir" className="text-xs font-medium">
        {t("newProject.dirLabel")}
      </label>
      <div className="flex items-center gap-2">
        <Input
          id="proj-dir"
          value={draft}
          onChange={(e) => void dispatch({ kind: "project.setDraft", dir: e.target.value })}
          placeholder={t("newProject.dirPlaceholder")}
          className="min-w-0 flex-1 font-mono text-xs"
        />
        {supportsPicker && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void dispatch({ kind: "project.pickDirectory" })}
          >
            <FolderOpen className="size-3.5" />
            {t("newProject.choose")}
          </Button>
        )}
      </div>
    </div>
  );
}
function ProjectName({ name }: { readonly name: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  return (
    <div className="space-y-1.5">
      <label htmlFor="proj-name" className="text-xs font-medium">
        {t("newProject.nameLabel")}
      </label>
      <Input
        id="proj-name"
        value={name}
        onChange={(e) => void dispatch({ kind: "project.setDraft", name: e.target.value })}
        placeholder={t("thread.optionalName")}
      />
    </div>
  );
}
function NewProjectForm() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const name = useSlice((s) => s.newProjectName);
  const draft = useSlice((s) => s.newProjectDir);
  const dir = draft.trim();
  const clis = useSlice((s) => s.clis);
  const selected = useSlice((s) => s.selectedCli);
  const preview = useSlice((s) => s.projectRootPreview);
  const inspected = preview && preview.dir === dir && preview.root;
  const options = resolveProjectCliOptions(clis);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const cli = choice || resolveInitialRuntime(clis, selected);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!dir || busy) return;
    setBusy(true);
    try {
      if (!inspected) {
        await dispatch({ kind: "project.inspect", dir });
        return;
      }
      const root = preview.root;
      const label = name.trim() || root.split("/").filter(Boolean).pop() || root;
      await dispatch({
        kind: "project.create",
        name: label,
        dir: root,
        dirs: [root],
        coordinatorCli: cli,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <ProjectDirectory draft={draft} />
      {inspected && (
        <section className="space-y-1.5 rounded-xl bg-secondary/70 p-3 text-xs">
          <div className="inline-flex items-center gap-1.5 font-medium">
            <FolderGit2 className="size-4" />
            {preview.branch || t("thread.read")}
          </div>
          <div className="font-mono break-all">{preview.root}</div>
          <p className="text-muted-foreground">{t("thread.authorize")}</p>
        </section>
      )}
      <ProjectName name={name} />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium">{t("thread.coordinator")}</span>
        <Select value={cli} onValueChange={setChoice}>
          <SelectTrigger aria-label={t("newProject.cliLabel")} className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                <span className="inline-flex items-center gap-2">
                  <CliBrandIcon cliId={o.id} />
                  {o.name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: false })}
        >
          {t("newProject.cancel")}
        </Button>
        {!inspected && (
          <Button type="submit" disabled={busy || !dir} data-testid="project-inspect">
            {t("thread.inspect")}
          </Button>
        )}
        {inspected && (
          <Button type="submit" disabled={busy} data-testid="project-submit">
            {t("thread.open")}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}

export function NewProjectDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.newProjectDialogOpen);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => void dispatch({ kind: "ui.setNewProjectDialog", open: next })}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("newProject.title")}</DialogTitle>
          <DialogDescription>{t("thread.projectDesc")}</DialogDescription>
        </DialogHeader>
        <NewProjectForm />
      </DialogContent>
    </Dialog>
  );
}
