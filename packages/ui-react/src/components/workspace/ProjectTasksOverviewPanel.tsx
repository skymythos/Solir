import { useState } from "react";
import { projectEvidence } from "@solir/stave";
import { Plus } from "lucide-react";
import type {
  ProjectArtifactSummary,
  SessionSummary,
  SessionThreadSummary,
  WorkspaceProject,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { OpenInHostMenu } from "../OpenInHostMenu";
import { ProjectArtifactsPanel } from "./ProjectArtifactsPanel";
import { ProjectDagBoardPanel } from "./ProjectDagBoardPanel";
import { ProjectMemoryPanel } from "../ui/ProjectMemoryPanel";
import { OverviewSectionTabList, ThreadFilterBar, ViewModeSwitch } from "./ProjectOverviewHeader";
import { ProjectThreadsSection } from "./ProjectThreadsSection";
import {
  projectSessions,
  type ProjectOverviewSection,
  type ProjectOverviewViewMode,
} from "../../lib/projectSessions";
import {
  buildEnrichedThreads,
  computeThreadFilterCounts,
  filterEnrichedThreads,
  type ThreadFilterCategory,
} from "../../lib/threadOverviewModel";

const EMPTY_ARTIFACTS: readonly ProjectArtifactSummary[] = Object.freeze([]);

function resolveTelemetryLookup(
  threadsBySession: Readonly<Record<string, readonly SessionThreadSummary[]>>,
  mainSession: SessionSummary | undefined,
  activeSessionId: string
): ReadonlyMap<string, SessionThreadSummary> {
  const key = mainSession?.id ?? activeSessionId;
  const list = threadsBySession[key] ?? [];
  return new Map(list.map((th) => [th.id, th]));
}

function OverviewTopBar({
  projectName,
  projectDir,
  overviewSection,
  overviewViewMode,
  threadCount,
  artifactCount,
  onSelectSection,
  onChangeViewMode,
  onNewThread,
}: {
  readonly projectName: string;
  readonly projectDir: string;
  readonly overviewSection: ProjectOverviewSection;
  readonly overviewViewMode: ProjectOverviewViewMode;
  readonly threadCount: number;
  readonly artifactCount: number;
  readonly onSelectSection: (section: ProjectOverviewSection) => void;
  readonly onChangeViewMode: (mode: ProjectOverviewViewMode) => void;
  readonly onNewThread: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/75 bg-card/60 px-5 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <OverviewSectionTabList
          activeSection={overviewSection}
          threadCount={threadCount}
          artifactCount={artifactCount}
          onSelect={onSelectSection}
        />
        <div className="hidden items-baseline gap-2 md:flex">
          <h2 className="font-sans text-sm font-semibold text-foreground">{projectName}</h2>
          <span className="max-w-[260px] truncate font-mono text-[11px] text-muted-foreground">
            {projectDir}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {overviewSection === "threads" && (
          <ViewModeSwitch viewMode={overviewViewMode} onChange={onChangeViewMode} />
        )}
        <OpenInHostMenu targetPath={projectDir} testId="solir-project-open-in-host-btn" />
        <Button size="sm" onClick={onNewThread} className="h-7 gap-1 px-2.5 text-xs">
          <Plus className="size-3.5" />
          <span>{t("projectTabs.newThread")}</span>
        </Button>
      </div>
    </div>
  );
}

export function ProjectTasksOverviewPanel({ project }: { project: WorkspaceProject }) {
  const dispatch = useDispatch();
  const sessions = useSlice((s) => s.sessions);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const stopBySession = useSlice((s) => s.stopBySession);
  const subagentsBySession = useSlice((s) => s.subagentsBySession);
  const projectConfig = useSlice((s) => s.projectConfig);
  const threadsBySession = useSlice((s) => s.threadsBySession);
  const approvalsById = useSlice((s) => s.approvalsById);
  const artifacts = useSlice((s) => s.projectArtifactsByProjectId[project.id] ?? EMPTY_ARTIFACTS);
  const overviewSection = useSlice((s) => s.projectOverview ?? "threads");
  const [overviewViewMode, setOverviewViewMode] = useState<ProjectOverviewViewMode>("kanban");

  const [activeFilter, setActiveFilter] = useState<ThreadFilterCategory>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { mainSession, threads: allThreads } = projectSessions(project, sessions);
  const telemetryMap = resolveTelemetryLookup(threadsBySession, mainSession, activeSessionId);
  const enriched = buildEnrichedThreads({
    threads: allThreads,
    evidence:
      mainSession &&
      projectEvidence(mainSession, {
        sessions,
        stopBySession,
        subagentsBySession,
        approvalsById,
        streamingBySession,
        projectConfig,
      }),
    telemetryMap,
    streamingBySession,
    approvalsById,
  });
  const counts = computeThreadFilterCounts(enriched);
  const visibleThreads = filterEnrichedThreads(enriched, activeFilter, searchQuery);

  const createThread = () => {
    void dispatch({
      kind: "session.create",
      projectId: project.id,
    });
  };

  const selectSection = (section: ProjectOverviewSection) => {
    void dispatch({ kind: "nav.openProjectOverview", section });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background/35">
      <OverviewTopBar
        projectName={project.name}
        projectDir={project.dir}
        overviewSection={overviewSection}
        overviewViewMode={overviewViewMode}
        threadCount={counts.all}
        artifactCount={artifacts.length}
        onSelectSection={selectSection}
        onChangeViewMode={setOverviewViewMode}
        onNewThread={createThread}
      />

      {overviewSection === "threads" && (
        <>
          <ThreadFilterBar
            activeFilter={activeFilter}
            counts={counts}
            searchQuery={searchQuery}
            onSelectFilter={setActiveFilter}
            onSearchChange={setSearchQuery}
          />
          <ProjectThreadsSection
            items={visibleThreads}
            totalCount={counts.all}
            viewMode={overviewViewMode}
            activeFilter={activeFilter}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </>
      )}

      {overviewSection !== "threads" && (
        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto w-full max-w-4xl px-6 py-5 pb-24">
            {overviewSection === "memory" && <ProjectMemoryPanel project={project} />}
            {overviewSection === "artifacts" && <ProjectArtifactsPanel project={project} />}
            {overviewSection === "dag" && <ProjectDagBoardPanel project={project} />}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
