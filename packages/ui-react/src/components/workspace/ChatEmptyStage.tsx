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
  const selectedCli = useSlice((s) => s.selectedCli);
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedEffort = useSlice((s) => s.selectedEffort);

  const activeProject = findActiveProject(projects, activeProjectId);
  const heading = resolveEmptyHeading(t, isZh, activeProject?.name);

  const dispatchStarter = (prompt: string) => {
    void dispatch({
      kind: "chat.send",
      sessionId: activeSessionId,
      prompt,
      cli: selectedCli,
      model: selectedModel || undefined,
      effort: selectedEffort || undefined,
      idempotencyKey: `starter-${Date.now()}`,
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10">
      <div className="flex max-w-[540px] flex-col items-center text-center">
        <SolirLogoMark className="size-8 text-foreground/22" />
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="mt-4 cursor-pointer font-sans text-[26px] font-medium tracking-[-0.03em] text-foreground transition-opacity duration-150 hover:opacity-75 focus-visible:outline-none"
        >
          {heading}
        </button>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
          {STARTER_ACTIONS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => dispatchStarter(resolveStarterPrompt(item, t, activeProject?.name))}
                className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-full border border-transparent bg-foreground/[0.045] px-3.5 text-[13px] font-normal text-foreground/80 transition-[background-color,border-color,color] duration-150 hover:border-border/70 hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="size-3.5 text-muted-foreground/80" />
                <span>{t(item.titleKey)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
