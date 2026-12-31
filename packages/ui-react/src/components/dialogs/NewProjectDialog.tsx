import { useState, type FormEvent } from "react";
import { ChevronRight, FolderOpen, FolderGit2 } from "lucide-react";
import type { CLIRuntimeInfo } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { InitialContext, useProjectFiles } from "../ui/ProjectStarter";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { resolveCliDisplayName } from "../CliBrandIcon";
import { availableRuntimeOptions } from "../ThreadControls";
import { ProjectCliSelect, type ProjectCliOption } from "./CatalogEditor";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { projectGoalLimit } from "../ui/projectMemoryContent";
import { Input } from "../ui/primitives";

export function resolveInitialRuntime(clis: readonly CLIRuntimeInfo[], selected: string) {
  const available = availableRuntimeOptions(clis);
  return available.find((o) => o.id === selected)?.id || available[0]?.id || "claude";
}
export function resolveProjectCliOptions(
  clis: readonly CLIRuntimeInfo[],
  preserveId?: string
): readonly ProjectCliOption[] {
  const base: ProjectCliOption[] = availableRuntimeOptions(clis).map(({ id, name }) => ({
    id,
    name,
  }));
  const kept = preserveId?.trim() ?? "";
  if (!kept || base.some((o) => o.id === kept)) return base;
  const matched = clis.find((c) => c.id === kept);
  return [...base, { id: kept, name: resolveCliDisplayName(kept, matched?.name), disabled: true }];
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
function ProjectActions({
  dir,
  hasName,
  inspected,
  busy,
}: {
  readonly dir: string;
  readonly hasName: boolean;
  readonly inspected: boolean;
  readonly busy: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <DialogFooter>
      <Button
        type="button"
        disabled={busy}
        variant="outline"
        onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: false })}
      >
        {t("newProject.cancel")}
      </Button>
      {!dir && (
        <Button type="submit" disabled={busy || !hasName} data-testid="project-create">
          {t("newProject.create")}
        </Button>
      )}
      {dir && !inspected && (
        <Button type="submit" disabled={busy} data-testid="project-inspect">
          {t("thread.inspect")}
        </Button>
      )}
      {inspected && (
        <Button type="submit" disabled={busy} data-testid="project-submit">
          {t("thread.open")}
        </Button>
      )}
    </DialogFooter>
  );
}

function ProjectGoal({
  goal,
  setGoal,
}: {
  readonly goal: string;
  readonly setGoal: (goal: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label className="grid gap-1.5 text-xs font-medium">
      {t("newProject.goal")}
      <textarea
        data-testid="project-goal"
        value={goal}
        onChange={(event) => setGoal(event.currentTarget.value)}
        maxLength={projectGoalLimit}
        rows={3}
        className="min-h-19 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-[13px] font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring"
        placeholder={t("newProject.goalPlaceholder")}
      />
    </label>
  );
}

function NewProjectForm() {
  const graph = useStaveGraph();
  const { stage } = useProjectFiles();
  const [files, setFiles] = useState<File[]>([]);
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
  const [goal, setGoal] = useState("");
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState<boolean>();
  const expanded = advanced ?? options.length === 0;
  const cli = choice || resolveInitialRuntime(clis, selected);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if ((!dir && !name.trim()) || busy) return;
    setBusy(true);
    try {
      if (dir && !inspected) {
        await dispatch({ kind: "project.inspect", dir });
        return;
      }
      const root = inspected || "";
      const revision = graph.getState().projectDraftRevision;
      await dispatch({
        kind: "project.create",
        name: name.trim() || root.split("/").filter(Boolean).pop() || root,
        dir: root,
        managedWorkspace: !root,
        initialGoal: goal,
        coordinatorCli: cli,
      });
      await stage?.(revision, files);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <ProjectName name={name} />
      <ProjectGoal goal={goal} setGoal={setGoal} />
      <ProjectDirectory draft={draft} />
      <InitialContext files={files} setFiles={setFiles} disabled={busy} />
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
      <button
        type="button"
        disabled={busy}
        aria-controls="project-coordinator-options"
        aria-expanded={expanded}
        onClick={() => setAdvanced(!expanded)}
        className="flex cursor-pointer items-center gap-1 py-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={(expanded && "rotate-90") || ""} size={14} />
        {t("coordination.advanced")}
      </button>
      <div id="project-coordinator-options" hidden={!expanded}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium">{t("thread.coordinator")}</span>
          <ProjectCliSelect
            value={cli}
            ariaLabel={t("newProject.cliLabel")}
            className="h-8 text-xs"
            connectTestId="new-project-connect-tools"
            options={options}
            onSelect={setChoice}
            onConnectTools={() => {
              void dispatch({ kind: "ui.setNewProjectDialog", open: false });
              void dispatch({ kind: "nav.setSettingsSection", section: "isolation" });
            }}
          />
        </div>
      </div>
      <ProjectActions dir={dir} hasName={!!name.trim()} inspected={!!inspected} busy={busy} />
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
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("newProject.title")}</DialogTitle>
          <DialogDescription>{t("thread.projectDesc")}</DialogDescription>
        </DialogHeader>
        <NewProjectForm />
      </DialogContent>
    </Dialog>
  );
}
