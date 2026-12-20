import { FolderOpen, Plus, MessageSquare } from "lucide-react";
import { Button } from "../ui/button";
import type { WorkspaceProject } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { SolirLogoMark } from "../SolirLogoMark";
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

export function ChatEmptyStage() {
  const dispatch = useDispatch();
  const { isZh, t } = useI18n();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);

  const activeProject = findActiveProject(projects, activeProjectId);
  const heading = resolveEmptyHeading(t, isZh, activeProject?.name);
  const coordinator = Boolean(activeSessionId && activeProject?.mainSessionId === activeSessionId);
  const newThread = async () => {
    await dispatch({ kind: "session.create", projectId: activeProject?.id });
    document.getElementById("solir-composer-input")?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10">
      <div className="flex max-w-[540px] flex-col items-center text-center">
        <SolirLogoMark className="size-8 text-foreground/22" />
        <h2 className="mt-4 text-[26px] font-medium tracking-tight">{heading}</h2>
        {coordinator && (
          <p className="mt-2 text-[13px] text-muted-foreground">{t("thread.emptyCoordinator")}</p>
        )}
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
