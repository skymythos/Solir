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
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-8">
      <div className="flex max-w-[540px] flex-col items-center text-center">
        <SolirLogoMark className="size-9 text-foreground/25" />
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="mt-3.5 cursor-pointer font-sans text-[24px] font-medium tracking-[-0.025em] text-foreground transition-opacity hover:opacity-80 focus-visible:outline-none"
        >
          {heading}
        </button>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {STARTER_ACTIONS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => dispatchStarter(resolveStarterPrompt(item, t, activeProject?.name))}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-card/90 px-3.5 text-[12.5px] font-medium text-foreground/85 transition-colors hover:border-border-strong hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="size-3.5 text-muted-foreground" />
                <span>{t(item.titleKey)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
