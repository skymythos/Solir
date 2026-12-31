import { GitBranch } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { localProjectMain, projectWorkspaceLocation, resolvedTargetEnv } from "@solir/stave";
import { useI18n } from "../i18n";
import { useSlice } from "../primitives/StaveContext";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { LinkedBranch } from "./LinkedBranch";
import { WorkspaceQuickSwitcher } from "./WorkspaceQuickSwitcher";
import { abbreviatePath, getProjectDirs } from "../lib/projectPaths";
import { ContextUsageBadge } from "./ContextUsageBadge";
import { WorkLocationPopover } from "./WorkLocationPopover";
import { RoleSelect } from "./ThreadControls";

function BranchContextPopover({
  branch,
  dirs,
  isolated,
}: {
  branch: string;
  dirs: readonly string[];
  isolated: boolean;
}) {
  const { t } = useI18n();
  const shortName = branch.replace(/^(feature\/solir-)([a-f0-9]{8})[a-f0-9]{24}$/, "$1$2…");

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={[branch, ...dirs].join(" · ")}
          data-testid={(isolated && "thread-worktree") || undefined}
          className="inline-flex h-6 min-w-0 max-w-[32%] cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary/75 hover:text-foreground"
        >
          <GitBranch className="size-3.5 shrink-0" />
          <span className="truncate">{shortName}</span>
          {dirs.length > 1 && (
            <span className="shrink-0 opacity-80">
              · {dirs.length} {t("empty.dirsUnit")}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-76 space-y-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
          <span className="font-semibold text-foreground">{t("composer.branchLabel")}</span>
          <span className="select-text break-all rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {branch}
          </span>
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">
            {isolated && t("thread.isolated")}
            {!isolated && t("composer.boundDirsTitle")}
          </div>
          {dirs.map((dir) => (
            <div
              key={dir}
              className="select-text break-all rounded-md border border-border/70 bg-secondary/45 px-2 py-1 font-mono text-[10.5px] text-foreground/90"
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

function ProjectBranch({
  project,
  session,
}: {
  project: WorkspaceProject;
  session?: SessionSummary;
}) {
  if (session?.worktreeMode === "linked") return <LinkedBranch session={session} />;
  if (session?.worktreePath)
    return (
      <BranchContextPopover
        branch={session.branch || session.worktreePath.split("/").pop() || ""}
        dirs={[session.worktreePath]}
        isolated
      />
    );
  if (!project.branch) return null;
  return (
    <BranchContextPopover branch={project.branch} dirs={getProjectDirs(project)} isolated={false} />
  );
}

function WorkspaceLocation({
  project,
  session,
}: {
  project: WorkspaceProject;
  session?: SessionSummary;
}) {
  const { t } = useI18n();
  const root = useSlice(projectWorkspaceLocation);
  if (!root && !session?.workspaceId) return <ProjectBranch project={project} session={session} />;
  if (!root)
    return (
      <span className="truncate px-2 text-[var(--warn)]">{t("workspaceMenu.unavailable")}</span>
    );
  return (
    <>
      <ProjectBranch project={project} session={root} />
      <span data-testid="workspace-location" className="ml-1 truncate border-l border-border pl-2">
        {(root.id === project.mainSessionId && t("workspaceMenu.original")) ||
          t("workspaceMenu.isolated")}
      </span>
    </>
  );
}

export function ComposerContextStrip() {
  const projects = useSlice((s) => s.projects);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeProject = findActiveProject(projects, activeProjectId);
  const session = useSlice((s) => s.sessions.find((x) => x.id === s.activeSessionId));
  const showLocation = useSlice(
    (s) =>
      s.sshHosts.length > 0 || s.connector.profiles.length > 0 || resolvedTargetEnv(s) !== "local"
  );
  const manual = useSlice((s) => s.composerMode === "propose" && Boolean(localProjectMain(s)));
  const coordinator = useSlice(
    (s) => !localProjectMain(s) && Boolean(session && session.id === activeProject?.mainSessionId)
  );
  const { t } = useI18n();

  return (
    <div className="flex min-w-0 items-center gap-0.5 px-1 pt-1 text-xs text-muted-foreground">
      {!session?.sideChat && <WorkspaceQuickSwitcher activeProject={activeProject} />}
      {activeProject && <WorkspaceLocation project={activeProject} session={session} />}
      {manual && (
        <span
          title={t("coordination.manualHint")}
          className="ml-1 truncate border-l border-border pl-2"
        >
          {t("threads.manualDispatch")}
        </span>
      )}
      {coordinator && <span className="truncate">{t("thread.coordinator")}</span>}
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {showLocation && !session?.sideChat && <WorkLocationPopover />}
        <RoleSelect />
        <ContextUsageBadge />
      </div>
    </div>
  );
}
