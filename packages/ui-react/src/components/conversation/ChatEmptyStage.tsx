import { localProjectMain } from "@solir/stave";
import { FolderOpen, Plus, MessageSquare, ListChecks } from "lucide-react";
import { Button } from "../ui/button";
import type { WorkspaceProject } from "@solir/protocol";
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
  const suggest = useSlice((s) => s.composerMode === "propose");
  let text = t("thread.emptyCoordinator");
  if (main && suggest) text = t("threads.intro");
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

export function ChatEmptyStage() {
  const dispatch = useDispatch();
  const { isZh, t } = useI18n();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);

  const activeProject = findActiveProject(projects, activeProjectId);
  const heading = resolveEmptyHeading(t, isZh, activeProject?.name);
  const coordinator = activeProject?.mainSessionId === activeSessionId && activeProject;
  const newThread = async () => {
    await dispatch({ kind: "session.create", projectId: activeProject?.id });
    document.getElementById("solir-composer-input")?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10">
      <div className="flex max-w-[540px] flex-col items-center text-center">
        <SolirLogoMark className="size-8 text-foreground/22" />
        <h2 className="mt-4 text-[26px] font-medium tracking-tight">{heading}</h2>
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
          {coordinator && (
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
