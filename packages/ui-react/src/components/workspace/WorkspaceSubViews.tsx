import { useSlice } from "../../primitives/StaveContext";
import { ConversationSurface } from "../conversation/ConversationSurface";
import {
  NativeComponentSlot,
  useNativeComponentRegistered,
} from "../../primitives/NativeComponentRegistry";
import { floatingBrowser } from "../../lib/floatingBrowser";
import { ComposerDock } from "../ComposerDock";
import { OrchestrationStatusStrip, TaskDock } from "../conversation/OrchestrationStatusStrip";
import { ProjectSessionTabBar } from "./ProjectSessionTabBar";
import { ProjectTasksOverviewPanel } from "./ProjectTasksOverviewPanel";
import { SessionIntegrationBar } from "./SessionIntegrationBar";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);

function WorkspaceComposer() {
  const inBrowser = useSlice(floatingBrowser);
  if (inBrowser) return null;
  return (
    <NativeComponentSlot
      id="solir.composer"
      mode="inline"
      className="h-0 w-full shrink-0"
      fallback={<ComposerDock />}
    />
  );
}
export function ChatMainCanvas() {
  const blockIds = useSlice((s) => s.blockIdsBySession[s.activeSessionId] ?? EMPTY_BLOCK_IDS);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);
  const tasksOverviewOpen = useSlice((s) => s.projectOverview !== null);
  const activeProject = projects.find((p) => p.id === activeProjectId);
  const showTasksOverview = Boolean(activeProject && tasksOverviewOpen);

  const nativeSidebar = useNativeComponentRegistered("solir.sidebar");
  const sidebarShowsProjects = useSlice(
    (s) =>
      s.sidebarOpenDesktop &&
      s.capabilities.viewportClass === "wide" &&
      s.sidebarEnvFilter !== "remote"
  );
  const showSessionTabs =
    nativeSidebar || !sidebarShowsProjects || activeProject?.executionEnv === "remote";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showSessionTabs && activeProject && <ProjectSessionTabBar project={activeProject} />}
      {showTasksOverview && activeProject && (
        <ProjectTasksOverviewPanel key={activeProject.id} project={activeProject} />
      )}
      {!showTasksOverview && (
        <>
          <SessionIntegrationBar />
          <OrchestrationStatusStrip />
          <ConversationSurface blockIds={blockIds} />
          <TaskDock />
          <WorkspaceComposer />
        </>
      )}
    </div>
  );
}
