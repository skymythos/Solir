import { useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ProjectArtifactsPanel } from "./ProjectArtifactsPanel";
import { ProjectThreadPanel } from "../conversation/ProjectThreadPanel";
import { SessionOverviewCard } from "./SessionOverviewCard";
import { localProjectMain, PANEL_LIMITS } from "@solir/stave";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { PanelResizeHandle } from "../PanelResizeHandle";

const minimumDockHeight = 260;
const projectListWidth = 360;
const projectDetailWidth = 420;

function onResize(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

function useAvailableWidth() {
  const viewport = useSyncExternalStore(
    onResize,
    () => window.innerWidth,
    () => 0
  );
  const split = useSlice((s) => s.workspaceLayoutMode === "split" && s.workbenchOpen);
  const tool = useSlice((s) => s.workbenchWidth);
  const sidebar = useSlice((s) => s.sidebarWidth);
  const left = useSlice((s) => s.sidebarOpenDesktop);
  const wide = useSlice((s) => s.capabilities.viewportClass === "wide");
  if (!wide) return { max: 0, canDockWithTools: false };
  let available = viewport - 420;
  if (left) available -= sidebar;
  const together = available - Math.min(tool, viewport * 0.64);
  if (split) available = together;
  return {
    max: Math.min(Math.floor(viewport / 2), available),
    canDockWithTools: together >= minimumDockHeight,
  };
}

function SummaryBody({
  onNavigate,
  compact,
}: {
  readonly onNavigate: () => void;
  readonly compact?: boolean;
}) {
  const main = useSlice(localProjectMain);
  const project = useSlice((s) => s.projects.find((item) => item.id === s.activeProjectId));
  if (!main || !project) return <SessionOverviewCard onNavigate={onNavigate} compact={compact} />;
  return (
    <ProjectThreadPanel
      key={project.id}
      onNavigate={onNavigate}
      compact={compact}
      artifacts={<ProjectArtifactsPanel compact project={project} />}
    >
      <SessionOverviewCard onNavigate={onNavigate} embedded />
    </ProjectThreadPanel>
  );
}

function VisibleSummary() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const width = useSlice((s) => {
    if (s.summaryWidth !== PANEL_LIMITS.summary.initial || !localProjectMain(s))
      return s.summaryWidth;
    if (s.projectThreads.selectedId) return projectDetailWidth;
    return projectListWidth;
  });
  const { max, canDockWithTools } = useAvailableWidth();
  const close = () => void dispatch({ kind: "ui.toggleSummary", open: false });
  const navigate = () => {
    if (!canDockWithTools) close();
  };
  if (max >= minimumDockHeight)
    return (
      <aside
        data-testid="solir-summary"
        aria-label={t("activity.summary")}
        className="relative h-full shrink-0 border-l border-border bg-card"
        style={{
          width: Math.min(width, max),
          maxWidth: max,
          paddingTop: "var(--solir-safe-top, 0px)",
        }}
      >
        <PanelResizeHandle side="summary" width={Math.min(width, max)} />
        <SummaryBody onNavigate={navigate} />
      </aside>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        data-testid="solir-summary"
        showClose={false}
        className="top-0 right-0 left-auto h-dvh w-[min(100vw,22rem)] max-w-full translate-x-0 translate-y-0 overflow-hidden rounded-none p-0 sm:rounded-l-2xl"
      >
        <DialogTitle className="sr-only">{t("activity.summary")}</DialogTitle>
        <SummaryBody onNavigate={close} compact />
      </DialogContent>
    </Dialog>
  );
}

export function SummaryRegion() {
  const open = useSlice((s) => s.activeTab === "chat" && s.summaryOpen);
  const key = useSlice((s) => s.sessionViewKey);
  if (!open) return null;
  return <VisibleSummary key={key} />;
}
