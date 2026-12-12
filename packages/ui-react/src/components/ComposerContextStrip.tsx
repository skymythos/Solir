import { useState } from "react";
import { Check, ChevronDown, FolderGit2, GitBranch, Plus, Search } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { resolvedTargetEnv } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { cn } from "../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Input, Separator } from "./ui/primitives";
import { WorkLocationPopover } from "./WorkLocationPopover";

function abbreviatePath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function getProjectDirs(project: WorkspaceProject): readonly string[] {
  if (project.dirs && project.dirs.length > 0) {
    return project.dirs;
  }
  return [project.dir];
}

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
        isSelected ? "bg-accent text-foreground" : "hover:bg-secondary/80 text-foreground"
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
        {dirCount > 1 ? (
          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {dirCount} {t("empty.dirsUnit")}
          </span>
        ) : null}
        <span className="rounded bg-secondary/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          {project.branch}
        </span>
        {isSelected ? <Check className="size-3.5 text-primary" /> : null}
      </div>
    </button>
  );
}

function WorkspaceQuickSwitcher({ activeProject }: { activeProject?: WorkspaceProject }) {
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

  const openNewProject = () => {
    setOpen(false);
    void dispatch({ kind: "ui.setNewProjectDialog", open: true });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-6 max-w-[190px] cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-foreground/90 transition-colors hover:bg-secondary/75"
        >
          <FolderGit2 className="size-3 shrink-0 text-primary/80" />
          <span className="truncate">
            {activeProject ? activeProject.name : t("composer.noWorkspace")}
          </span>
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
        {projects.length > 4 ? (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("composer.filterWorkspaces")}
              className="h-7 pl-7 text-xs"
            />
          </div>
        ) : null}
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
              !activeProject ? "bg-accent font-medium text-foreground" : "hover:bg-secondary/80"
            )}
          >
            <span>{t("composer.quickChatMode")}</span>
            {!activeProject ? <Check className="size-3.5 text-primary" /> : null}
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

function BranchContextPopover({ project }: { project: WorkspaceProject }) {
  const { t } = useI18n();
  const dirs = getProjectDirs(project);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-6 max-w-[180px] cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-secondary/75 hover:text-foreground"
        >
          <GitBranch className="size-3 shrink-0" />
          <span className="truncate">{project.branch}</span>
          {dirs.length > 1 ? (
            <span className="shrink-0 opacity-80">
              · {dirs.length} {t("empty.dirsUnit")}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-76 space-y-2 p-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-foreground">{t("composer.branchLabel")}</span>
          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {project.branch}
          </span>
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">
            {t("composer.boundDirsTitle")} ({dirs.length})
          </div>
          {dirs.map((dir) => (
            <div
              key={dir}
              className="truncate rounded-md border border-border/70 bg-secondary/45 px-2 py-1 font-mono text-[10.5px] text-foreground/90"
              title={dir}
            >
              {abbreviatePath(dir)}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function findActiveProject(projects: readonly WorkspaceProject[], activeProjectId: string | null) {
  if (!activeProjectId) return undefined;
  return projects.find((p) => p.id === activeProjectId);
}

export function ComposerContextStrip() {
  const projects = useSlice((s) => s.projects);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeProject = findActiveProject(projects, activeProjectId);

  return (
    <div className="flex flex-wrap items-center gap-1 px-2 pt-1 pb-1.5 text-[11.5px] text-muted-foreground">
      <WorkLocationPopover />
      <span className="text-border-strong">/</span>
      <WorkspaceQuickSwitcher activeProject={activeProject} />
      {activeProject && (
        <>
          <span className="text-border-strong">/</span>
          <BranchContextPopover project={activeProject} />
        </>
      )}
    </div>
  );
}
