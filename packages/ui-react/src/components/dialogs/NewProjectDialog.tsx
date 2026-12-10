import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Folder, FolderOpen, Plus, X } from "lucide-react";
import type { CLIRuntimeInfo } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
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

function ProjectFolderList({
  dirs,
  onRemove,
}: {
  dirs: readonly string[];
  onRemove: (dir: string) => void;
}) {
  const { t } = useI18n();
  if (dirs.length === 0) return null;
  return (
    <ul className="max-h-36 space-y-1.5 overflow-y-auto pt-1">
      {dirs.map((item, idx) => (
        <li
          key={item}
          className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/45 px-2.5 py-1.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate font-mono text-xs text-foreground" title={item}>
              {item}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {dirs.length > 1 && idx === 0 && (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {t("newProject.primary")}
              </span>
            )}
            <button
              type="button"
              onClick={() => onRemove(item)}
              className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              aria-label={`Remove ${item}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function collectPendingDirs(dirs: readonly string[], draftDir: string): string[] {
  const trimmed = draftDir.trim();
  if (!trimmed || dirs.includes(trimmed)) return [...dirs];
  return [...dirs, trimmed];
}

function formatDirCountSuffix(count: number): string {
  if (count > 0) return ` (${count})`;
  return "";
}

function ProjectDirectoriesField() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const dir = useSlice((s) => s.newProjectDir);
  const dirs = useSlice((s) => s.newProjectDirs);
  const supportsFilePicker = useSlice((s) => s.capabilities.supportsFilePicker);

  const handleDirKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || !dir.trim()) return;
    e.preventDefault();
    void dispatch({ kind: "project.addDraftDir", dir });
  };

  return (
    <div className="space-y-1">
      <label htmlFor="proj-dir" className="text-xs font-medium text-foreground">
        {t("newProject.dirsLabel")}
        {formatDirCountSuffix(dirs.length)}
      </label>
      <div className="flex items-center gap-2">
        <Input
          id="proj-dir"
          value={dir}
          onChange={(e) => void dispatch({ kind: "project.setDraft", dir: e.target.value })}
          onKeyDown={handleDirKeyDown}
          placeholder={t("newProject.dirPlaceholder")}
          className="font-mono text-xs"
        />
        {dir.trim().length > 0 && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void dispatch({ kind: "project.addDraftDir", dir })}
            className="shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("newProject.add")}</span>
          </Button>
        )}
        {supportsFilePicker && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void dispatch({ kind: "project.pickDirectory" })}
            className="shrink-0"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>{t("newProject.choose")}</span>
          </Button>
        )}
      </div>
      <ProjectFolderList
        dirs={dirs}
        onRemove={(target) => void dispatch({ kind: "project.removeDraftDir", dir: target })}
      />
    </div>
  );
}

const DEFAULT_PROJECT_CLI_IDS = ["claude", "codex", "agy", "gemini", "qwen", "pi", "auto"] as const;

export interface ProjectCliOption {
  readonly id: string;
  readonly name: string;
}

export function resolveProjectCliOptions(
  clis: readonly CLIRuntimeInfo[]
): readonly ProjectCliOption[] {
  if (clis.length === 0) {
    return DEFAULT_PROJECT_CLI_IDS.map((id) => ({ id, name: resolveCliDisplayName(id) }));
  }
  const enabled = clis.filter((c) => c.enabled);
  if (enabled.length === 0) {
    return DEFAULT_PROJECT_CLI_IDS.map((id) => ({ id, name: resolveCliDisplayName(id) }));
  }
  const options = enabled.map((c) => ({
    id: c.id,
    name: resolveCliDisplayName(c.id, c.name),
  }));
  const hasAuto = options.some((opt) => opt.id === "auto");
  if (hasAuto) return options;
  return [...options, { id: "auto", name: resolveCliDisplayName("auto") }];
}

export function NewProjectDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.newProjectDialogOpen);
  const name = useSlice((s) => s.newProjectName);
  const dir = useSlice((s) => s.newProjectDir);
  const dirs = useSlice((s) => s.newProjectDirs);
  const clis = useSlice((s) => s.clis);
  const [cli, setCli] = useState("claude");
  const cliOptions = resolveProjectCliOptions(clis);

  const finalDirs = collectPendingDirs(dirs, dir);
  const canSubmit = name.trim().length > 0 && finalDirs.length > 0;

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const primaryDir = finalDirs[0];
    if (!name.trim() || !primaryDir) return;
    void dispatch({
      kind: "project.create",
      name: name.trim(),
      dir: primaryDir,
      dirs: finalDirs,
      coordinatorCli: cli,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => void dispatch({ kind: "ui.setNewProjectDialog", open: next })}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("newProject.title")}</DialogTitle>
          <DialogDescription>{t("newProject.desc")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="proj-name" className="text-xs font-medium text-foreground">
              {t("newProject.nameLabel")}
            </label>
            <Input
              id="proj-name"
              value={name}
              onChange={(e) => void dispatch({ kind: "project.setDraft", name: e.target.value })}
              placeholder={t("newProject.namePlaceholder")}
            />
          </div>

          <ProjectDirectoriesField />

          <div className="space-y-1">
            <span className="text-xs font-medium text-foreground">{t("newProject.cliLabel")}</span>
            <Select value={cli} onValueChange={setCli}>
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

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: false })}
            >
              {t("newProject.cancel")}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {t("newProject.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
