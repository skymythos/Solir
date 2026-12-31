import { agentWorkspace, localProjectMain } from "@solir/stave";
import { FolderOpen, GitBranch, Plus, MessageSquare, ListChecks } from "lucide-react";
import { Button } from "../ui/button";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { SolirLogoMark } from "../ui/SolirLogoMark";
import { resolveStarterPrompt, STARTER_ACTIONS } from "./starterActions";

function findActiveProject(projects: readonly WorkspaceProject[], activeProjectId: string | null) {
  if (!activeProjectId) return undefined;
  return projects.find((p) => p.id === activeProjectId);
}

function resolveEmptyHeading(
  t: (key: MessageKey) => string,
  isZh: boolean,
  projectName: string | undefined
): string {
  if (!projectName) {
    return t("empty.whatBuild");
  }
  if (isZh) {
    return `${t("empty.readyInPrefix")}${projectName}`;
  }
  return `${t("empty.readyInPrefix")} ${projectName}`;
}

function CoordinatorIntro() {
  const { t } = useI18n();
  const main = useSlice(localProjectMain);
  const mode = useSlice((s) => s.composerMode);
  let text = t("thread.emptyCoordinator");
  if (main && mode === "propose") text = t("threads.intro");
  if (main && mode === "coordinate") text = t("coordination.autoIntro");
  return <p className="mt-2 max-w-md text-[13px] leading-5 text-muted-foreground">{text}</p>;
}

function PlanStarter({ project }: { readonly project: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const canSeed = useSlice(
    (s) => localProjectMain(s) && s.composerMode === "propose" && !s.composerDraft.trim()
  );
  if (!canSeed) return null;
  const seed = () => {
    void dispatch({ kind: "composer.seedDraft", text: t("threads.planPrompt", { project }) });
    document.getElementById("solir-composer-input")?.focus();
  };
  return (
    <Button variant="outline" onClick={seed}>
      <ListChecks />
      {t("threads.planTitle")}
    </Button>
  );
}

function EmptyTitle({ project }: { readonly project?: WorkspaceProject }) {
  const { isZh, t } = useI18n();
  const main = useSlice(localProjectMain);
  const heading = (main && project?.name) || resolveEmptyHeading(t, isZh, project?.name);
  return (
    <>
      {!main && <SolirLogoMark className="size-8 text-foreground/22" />}
      <h2 className="mt-4 max-w-full text-[26px] font-medium tracking-tight [overflow-wrap:anywhere]">
        {heading}
      </h2>
    </>
  );
}

export function ChatEmptyStage() {
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);

  const activeProject = findActiveProject(projects, activeProjectId);
  const workspace = useSlice((s) => s.composerMode === "workspace" && agentWorkspace(s));
  if (activeProject && workspace)
    return <WorkspaceIntro project={activeProject} workspace={workspace} />;
  return <ConversationStarter activeProject={activeProject} />;
}

function ConversationStarter({ activeProject }: { readonly activeProject?: WorkspaceProject }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const main = useSlice(localProjectMain);
  const coordinator = activeProject?.mainSessionId === activeSessionId && activeProject;
  const newThread = async () => {
    await dispatch({ kind: "session.create", projectId: activeProject?.id });
    document.getElementById("solir-composer-input")?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10">
      <div className="flex max-w-[540px] flex-col items-center text-center">
        <EmptyTitle project={activeProject} />
        {coordinator && <CoordinatorIntro />}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {!activeProject && (
            <>
              <Button
                onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
                data-testid="welcome-project"
              >
                <FolderOpen />
                {t("thread.open")}
              </Button>
              <Button variant="outline" onClick={newThread}>
                <MessageSquare />
                {t("thread.independent")}
              </Button>
              <Button
                variant="ghost"
                onClick={() =>
                  void dispatch({ kind: "nav.setSettingsSection", section: "isolation" })
                }
                data-testid="welcome-tools"
              >
                {t("thread.tools")}
              </Button>
            </>
          )}
          {coordinator && <PlanStarter project={coordinator.name} />}
          {coordinator && !main && (
            <Button variant="outline" onClick={newThread}>
              <Plus />
              {t("thread.newThread")}
            </Button>
          )}
          {activeProject &&
            !coordinator &&
            STARTER_ACTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <Button
                  key={item.id}
                  variant="secondary"
                  onClick={() =>
                    void dispatch({
                      kind: "composer.seedDraft",
                      text: resolveStarterPrompt(item, t, activeProject.name),
                    })
                  }
                >
                  <Icon />
                  {t(item.titleKey)}
                </Button>
              );
            })}
        </div>
      </div>
    </div>
  );
}

function WorkspaceIntro({
  project,
  workspace,
}: {
  readonly project: WorkspaceProject;
  readonly workspace: SessionSummary;
}) {
  const { t } = useI18n();
  const isolated = workspace.id !== project.mainSessionId;
  const branch = (isolated && workspace.branch) || project.branch;
  const Icon = (isolated && GitBranch) || FolderOpen;
  let heading = t("perm.originalHeading");
  let description = t("perm.originalHint", { project: project.name });
  if (isolated) {
    heading = t("perm.isolatedHeading");
    description = t("perm.isolatedHint", {
      branch,
      base: project.branch || t("workspaceMenu.original"),
    });
  }
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10 text-center"
      data-testid="workspace-intro"
    >
      <div className="flex max-w-full items-center gap-2 text-sm text-muted-foreground">
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{project.name}</span>
        {branch && <span className="opacity-50">/</span>}
        {branch && <span className="truncate">{branch}</span>}
      </div>
      <h2 className="mt-3 max-w-full text-[26px] font-semibold tracking-tight [overflow-wrap:anywhere]">
        {heading}
      </h2>
      <p className="mt-3 max-w-lg text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
        {description}
      </p>
    </div>
  );
}
