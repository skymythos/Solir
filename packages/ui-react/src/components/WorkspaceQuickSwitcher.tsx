import { useState } from "react";
import { Check, ChevronDown, FolderGit2, Plus, Search } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { resolvedTargetEnv } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { cn } from "../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Input, Separator } from "./ui/primitives";
import { abbreviatePath, getProjectDirs } from "../lib/projectPaths";

const workspaceFilterThreshold = 4;

function ProjectSwitcherRow({
  project,
  isSelected,
  onSelect,
}: {
  project: WorkspaceProject;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const dirCount = getProjectDirs(project).length;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
        "text-foreground",
        isSelected && "bg-accent",
        !isSelected && "hover:bg-secondary/80"
      )}
    >
      <FolderGit2 className="size-3.5 shrink-0 text-primary/80" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium">{project.name}</div>
        <div className="truncate font-mono text-[10px] text-muted-foreground">
          {abbreviatePath(project.dir)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {dirCount > 1 && (
          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {dirCount} {t("empty.dirsUnit")}
          </span>
        )}
        <span className="rounded bg-secondary/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          {project.branch}
        </span>
        {isSelected && <Check className="size-3.5 text-primary" />}
      </div>
    </button>
  );
}

export function WorkspaceQuickSwitcher({ activeProject }: { activeProject?: WorkspaceProject }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const projects = useSlice((s) => s.projects);
  const targetEnv = useSlice(resolvedTargetEnv);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");

  const query = filter.trim().toLowerCase();
  const envProjects = projects.filter(
    (p) => !p.archived && (p.executionEnv ?? "local") === targetEnv
  );
  const filteredProjects = envProjects.filter(
    (p) => !query || p.name.toLowerCase().includes(query) || p.dir.toLowerCase().includes(query)
  );

  const selectProject = (projectId: string | null) => {
    void dispatch({ kind: "project.select", projectId });
    setOpen(false);
    setFilter("");
  };

  const projectLabel = activeProject?.name ?? t("composer.noWorkspace");
  const openNewProject = () => {
    setOpen(false);
    void dispatch({ kind: "ui.setNewProjectDialog", open: true });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={projectLabel}
          className="inline-flex h-6 min-w-0 max-w-[42%] cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors hover:bg-secondary/75"
        >
          <FolderGit2 className="size-3.5 shrink-0" />
          <span className="truncate">{projectLabel}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-76 space-y-2 p-2">
        <div className="flex items-center justify-between px-1.5 pt-0.5">
          <span className="text-xs font-semibold text-foreground">
            {t("composer.switchWorkspace")}
          </span>
          <span className="font-mono text-[10px] text-muted-foreground">{projects.length}</span>
        </div>
        {projects.length > workspaceFilterThreshold && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("composer.filterWorkspaces")}
              className="h-7 pl-7 text-xs"
            />
          </div>
        )}
        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {filteredProjects.map((proj) => (
            <ProjectSwitcherRow
              key={proj.id}
              project={proj}
              isSelected={proj.id === activeProjectId}
              onSelect={() => selectProject(proj.id)}
            />
          ))}
        </div>
        <Separator />
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => selectProject(null)}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
              !activeProject && "bg-accent font-medium text-foreground",
              activeProject && "hover:bg-secondary/80"
            )}
          >
            <span>{t("composer.quickChatMode")}</span>
            {!activeProject && <Check className="size-3.5 text-primary" />}
          </button>
          <button
            type="button"
            onClick={openNewProject}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-primary transition-colors hover:bg-secondary/80"
          >
            <Plus className="size-3.5" />
            <span>{t("composer.addWorkspaceAction")}</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
