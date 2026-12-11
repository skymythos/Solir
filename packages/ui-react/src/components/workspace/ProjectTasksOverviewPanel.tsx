import { BookOpen, Layers, Package, Plus } from "lucide-react";
import type { SessionSummary, SessionThreadSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { ProjectArtifactsPanel } from "./ProjectArtifactsPanel";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { ProjectThreadsSection } from "./ProjectThreadsSection";
import {
  partitionProjectSessionsForUi,
  setProjectOverviewSection,
  useProjectViewSnapshot,
  type ProjectOverviewSection,
} from "./projectViewMode";

function resolveTelemetryLookup(
  threadsBySession: Readonly<Record<string, readonly SessionThreadSummary[]>>,
  mainSession: SessionSummary | undefined,
  activeSessionId: string
): ReadonlyMap<string, SessionThreadSummary> {
  const key = mainSession?.id ?? activeSessionId;
  const list = threadsBySession[key] ?? [];
  return new Map(list.map((th) => [th.id, th]));
}

function overviewSectionTabClass(active: boolean): string {
  if (active) {
    return "bg-background text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
}

function OverviewSectionTabList({
  activeSection,
  threadCount,
  artifactCount,
  onSelect,
}: {
  readonly activeSection: ProjectOverviewSection;
  readonly threadCount: number;
  readonly artifactCount: number;
  readonly onSelect: (section: ProjectOverviewSection) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="tablist"
      aria-label={t("projectTabs.tasksOverview")}
      className="inline-flex items-center gap-1 rounded-xl border border-border/70 bg-secondary/50 p-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "threads"}
        onClick={() => onSelect("threads")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "threads")
        )}
      >
        <Layers className="size-3.5" />
        <span>
          {t("projectKnowledge.tabThreads")} ({threadCount})
        </span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "memory"}
        onClick={() => onSelect("memory")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "memory")
        )}
      >
        <BookOpen className="size-3.5" />
        <span>{t("projectKnowledge.tabMemory")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "artifacts"}
        onClick={() => onSelect("artifacts")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "artifacts")
        )}
      >
        <Package className="size-3.5" />
        <span>
          {t("projectKnowledge.tabArtifacts")} ({artifactCount})
        </span>
      </button>
    </div>
  );
}

export function ProjectTasksOverviewPanel({ project }: { project: WorkspaceProject }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const sessions = useSlice((s) => s.sessions);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const threadsBySession = useSlice((s) => s.threadsBySession);
  const artifacts = useSlice((s) => s.projectArtifactsByProjectId[project.id] ?? []);
  const { overviewSection } = useProjectViewSnapshot();

  const { mainSession, threads } = partitionProjectSessionsForUi(project, sessions);
  const telemetryMap = resolveTelemetryLookup(threadsBySession, mainSession, activeSessionId);

  const handleNewThread = () => {
    void dispatch({
      kind: "session.create",
      projectId: project.id,
      parentSessionId: mainSession?.id,
      useWorktree: project.isGitRepo,
      title: `Thread #${threads.length + 1}`,
    });
  };

  const selectSection = (section: ProjectOverviewSection) => {
    setProjectOverviewSection(section);
    if (section === "memory") {
      void dispatch({ kind: "project.loadMemory", projectId: project.id });
    }
    if (section === "artifacts") {
      void dispatch({ kind: "project.loadArtifacts", projectId: project.id });
    }
  };

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto w-full max-w-[748px] space-y-4 px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="font-sans text-base font-semibold text-foreground">
              {t("projectTabs.tasksOverview")} · {project.name}
            </h2>
            <p className="font-mono text-[11px] text-muted-foreground">{project.dir}</p>
          </div>
          <Button size="sm" onClick={handleNewThread} className="h-7 gap-1 px-2.5 text-xs">
            <Plus className="size-3.5" />
            <span>{t("projectTabs.newThread")}</span>
          </Button>
        </div>

        <OverviewSectionTabList
          activeSection={overviewSection}
          threadCount={threads.length}
          artifactCount={artifacts.length}
          onSelect={selectSection}
        />

        {overviewSection === "threads" && (
          <ProjectThreadsSection
            threads={threads}
            telemetryMap={telemetryMap}
            streamingBySession={streamingBySession}
          />
        )}
        {overviewSection === "memory" && <ProjectMemoryPanel project={project} />}
        {overviewSection === "artifacts" && <ProjectArtifactsPanel project={project} />}
      </div>
    </ScrollArea>
  );
}
