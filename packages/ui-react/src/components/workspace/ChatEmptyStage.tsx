import type { WorkspaceProject } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { SolirLogoMark } from "../SolirLogoMark";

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
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);

  const activeProject = findActiveProject(projects, activeProjectId);
  const heading = resolveEmptyHeading(t, isZh, activeProject?.name);

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-8">
      <div className="flex max-w-[460px] flex-col items-center text-center">
        <SolirLogoMark className="size-10 text-foreground/20" />
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="mt-4 cursor-pointer font-sans text-[24px] font-medium tracking-[-0.025em] text-foreground transition-opacity hover:opacity-80 focus-visible:outline-none"
        >
          {heading}
        </button>
      </div>
    </div>
  );
}
