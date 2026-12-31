import { ProjectInputs } from "../ui/ProjectInputs";
import { FolderOpen } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { EnvironmentDetails, SummaryResources } from "./SummaryActivity";
import { ContextInstructions, ContextSources } from "./ContextSources";

export function ProjectContext({
  onNavigate,
  children,
}: {
  readonly onNavigate: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const connected = useSlice((s) => s.connected);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const projectId = project?.id;
  const openFile = (path: string) => {
    if (!projectId) return;
    void dispatch({ kind: "project.readFile", projectId, path });
    onNavigate();
  };
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !projectId || !connected) return;
      void dispatch({ kind: "project.loadMemory", projectId });
      void dispatch({ kind: "project.loadArtifacts", projectId });
      void dispatch({ kind: "files.browse" });
    },
    [connected, dispatch, projectId]
  );
  const open = () => {
    void dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    onNavigate();
  };
  return (
    <div
      data-testid="project-context"
      ref={load}
      className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto"
    >
      {projectId && <ContextInstructions projectId={projectId} />}
      {projectId && connected && <ProjectInputs key={"inputs-" + viewKey} projectId={projectId} />}
      {projectId && <ContextSources key={projectId} onOpen={openFile} />}
      <div className="grid gap-1 p-3">
        <Button type="button" size="sm" variant="outline" onClick={open}>
          <FolderOpen />
          {t("threads.files")}
        </Button>
      </div>
      {project && <section className="border-t border-border/60 p-3.5">{children}</section>}
      <SummaryResources group="outputs" close={onNavigate} />
      <SummaryResources group="sources" close={onNavigate} />
      <EnvironmentDetails />
    </div>
  );
}
