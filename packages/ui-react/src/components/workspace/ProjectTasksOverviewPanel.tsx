import { useState } from "react";
import { FolderOpen, GitBranch, Plus } from "lucide-react";
import type { SessionSummary, SessionThreadSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { ProjectArtifactsPanel } from "./ProjectArtifactsPanel";
import { ProjectDagBoardPanel } from "./ProjectDagBoardPanel";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { OverviewSectionTabList, ThreadFilterBar, ViewModeSwitch } from "./ProjectOverviewHeader";
import { ProjectThreadsSection } from "./ProjectThreadsSection";
import {
  setProjectOverviewSection,
  setProjectOverviewViewMode,
  useProjectViewSnapshot,
  type ProjectOverviewSection,
  type ProjectOverviewViewMode,
} from "./projectViewMode";
import {
  buildEnrichedThreads,
  collectProjectThreadSessions,
  computeThreadFilterCounts,
  filterEnrichedThreads,
  type ThreadFilterCategory,
} from "./threadOverviewModel";

function resolveTelemetryLookup(
  threadsBySession: Readonly<Record<string, readonly SessionThreadSummary[]>>,
  mainSession: SessionSummary | undefined,
  activeSessionId: string
): ReadonlyMap<string, SessionThreadSummary> {
  const key = mainSession?.id ?? activeSessionId;
  const list = threadsBySession[key] ?? [];
  return new Map(list.map((th) => [th.id, th]));
}

function resolveMainProjectSession(
  project: WorkspaceProject,
  sessions: readonly SessionSummary[]
): SessionSummary | undefined {
  const projSessions = sessions.filter((s) => !s.archived && s.projectId === project.id);
  if (project.mainSessionId) {
    const byId = projSessions.find((s) => s.id === project.mainSessionId);
    if (byId) return byId;
  }
  return projSessions.find((s) => !s.parentSessionId && s.worktreeMode !== "worktree");
}

function OverviewTopBar({
  projectName,
  projectDir,
  isGitRepo,
  overviewSection,
  overviewViewMode,
  threadCount,
  artifactCount,
  onSelectSection,
  onChangeViewMode,
  onOpenExternal,
  onNewThread,
  onNewWorktreeThread,
}: {
  readonly projectName: string;
  readonly projectDir: string;
  readonly isGitRepo: boolean;
  readonly overviewSection: ProjectOverviewSection;
  readonly overviewViewMode: ProjectOverviewViewMode;
  readonly threadCount: number;
  readonly artifactCount: number;
  readonly onSelectSection: (section: ProjectOverviewSection) => void;
  readonly onChangeViewMode: (mode: ProjectOverviewViewMode) => void;
  readonly onOpenExternal: () => void;
  readonly onNewThread: () => void;
  readonly onNewWorktreeThread: () => void;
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
        <Button
          size="sm"
          variant="outline"
          onClick={onOpenExternal}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <FolderOpen className="size-3.5" />
          <span>{t("orch.openExternal")}</span>
        </Button>
        {isGitRepo && (
          <Button
            size="sm"
            variant="outline"
            onClick={onNewWorktreeThread}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <GitBranch className="size-3.5" />
            <span>{t("projectTabs.newWorktreeThread")}</span>
          </Button>
        )}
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
  const threadsBySession = useSlice((s) => s.threadsBySession);
  const approvalsById = useSlice((s) => s.approvalsById);
  const artifacts = useSlice((s) => s.projectArtifactsByProjectId[project.id] ?? []);
  const { overviewSection, overviewViewMode } = useProjectViewSnapshot();

  const [activeFilter, setActiveFilter] = useState<ThreadFilterCategory>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const mainSession = resolveMainProjectSession(project, sessions);
  const allThreads = collectProjectThreadSessions(project, sessions);
  const telemetryMap = resolveTelemetryLookup(threadsBySession, mainSession, activeSessionId);
  const enriched = buildEnrichedThreads({
    threads: allThreads,
    telemetryMap,
    streamingBySession,
    approvalsById,
  });
  const counts = computeThreadFilterCounts(enriched);
  const visibleThreads = filterEnrichedThreads(enriched, activeFilter, searchQuery);

  const createThread = (useWorktree: boolean) => {
    void dispatch({
      kind: "session.create",
      projectId: project.id,
      parentSessionId: mainSession?.id,
      useWorktree,
      title: `Thread #${counts.all + 1}`,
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
    if (section === "dag") {
      void dispatch({ kind: "orchestration.dagRefresh", projectId: project.id });
    }
  };

  const openExternal = () => {
    if (!project.dir) return;
    void dispatch({ kind: "workspace.openInHost", path: project.dir });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background/35">
      <OverviewTopBar
        projectName={project.name}
        projectDir={project.dir}
        isGitRepo={project.isGitRepo}
        overviewSection={overviewSection}
        overviewViewMode={overviewViewMode}
        threadCount={counts.all}
        artifactCount={artifacts.length}
        onSelectSection={selectSection}
        onChangeViewMode={setProjectOverviewViewMode}
        onOpenExternal={openExternal}
        onNewThread={() => createThread(false)}
        onNewWorktreeThread={() => createThread(true)}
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
