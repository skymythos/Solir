import { FolderOpen } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { EnvironmentDetails, SummaryResources } from "./SummaryActivity";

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
  const projectId = project?.id;
  const load = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !projectId || !connected) return;
      void dispatch({ kind: "project.loadArtifacts", projectId });
    },
    [connected, dispatch, projectId]
  );
  const open = () => {
    void dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    onNavigate();
  };
  return (
    <div ref={load} className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="p-3">
        <Button type="button" size="sm" variant="outline" onClick={open}>
          <FolderOpen />
          {t("threads.files")}
        </Button>
      </div>
      <SummaryResources group="outputs" close={onNavigate} />
      <SummaryResources group="sources" close={onNavigate} />
      {project && <section className="border-t border-border/60 p-3.5">{children}</section>}
      <EnvironmentDetails />
    </div>
  );
}
