import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
import { useRef, type ReactNode } from "react";
import { useConversationHistory } from "../../primitives/useHistoryCursor";
import { ConversationFindBar } from "./ConversationFindBar";
import { HistoryBoundary } from "./HistoryBoundary";
import type { BlockStructuralDescriptor, ConversationDetailMode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import {
  buildConversationDisplayNodes,
  type ConversationDisplayNode,
} from "../../lib/turnActivityModel";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import {
  NativeComponentSlot,
  useNativeComponentRegistered,
} from "../../primitives/NativeComponentRegistry";
import { AutoScrollViewport } from "../../primitives/AutoScrollViewport";
import { VirtualizedMessageList } from "../../primitives/VirtualizedMessageList";
import { HistoryDialog } from "../dialogs/HistoryDialog";
import { StreamBlockRow } from "../StreamBlockRow";
import { TurnActivityDisclosure } from "../TurnActivityDisclosure";
import { ComposerDock } from "../ComposerDock";
import { replacesTool, useThreadApproval } from "../portal/ThreadApproval";
import { ComposerPortalDock } from "../portal/ComposerPortalDock";
import { SelectionQuotePopover } from "../SelectionQuotePopover";
import { ChatEmptyStage } from "./ChatEmptyStage";
import { ConversationTimelineRail } from "./ConversationTimelineRail";
import { OrchestrationStatusStrip, TaskDock } from "./OrchestrationStatusStrip";
import { ProjectSessionTabBar } from "./ProjectSessionTabBar";
import { ProjectTasksOverviewPanel } from "./ProjectTasksOverviewPanel";
import { SessionIntegrationBar } from "./SessionIntegrationBar";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);
const EMPTY_DESCRIPTORS: readonly BlockStructuralDescriptor[] = Object.freeze([]);

function PendingAssistantStatus() {
  const sending = useSlice((s) => s.composerSending);
  const { t } = useI18n();
  const tool = useSlice((s) => {
    const sid = s.activeSessionId;
    const last = s.blockDescriptorsBySession[sid]?.findLast((item) => item.role === "user");
    if (last && s.blocksById[last.id]?.cli) return s.blocksById[last.id]?.cli;
    return s.sessions.find((session) => session.id === sid)?.cli;
  });
  const waiting = useSlice((s) =>
    Object.values(s.approvalsById).some(
      (a) => a.status === "pending" && (a.sessionId === s.activeSessionId || !a.sessionId)
    )
  );
  if (waiting) return null;
  return (
    <output
      data-testid="solir-chat-thinking-indicator"
      className="flex w-full min-w-0 items-center gap-2 py-1 text-[13px] text-muted-foreground"
    >
      {tool && (
        <>
          <CliBrandIcon cliId={tool} className="size-3.5" />
          <span className="text-xs font-medium text-foreground/85">
            {resolveCliDisplayName(tool)}
          </span>
        </>
      )}
      <span className="size-1.5 animate-pulse rounded-full bg-primary/65" aria-hidden="true" />
      <span>
        {sending && t("stream.sending")}
        {!sending && t("stream.thinkingIndicator")}
      </span>
    </output>
  );
}
function resolveDisplayNodeKey(node: ConversationDisplayNode): string {
  if (node.kind === "activity_group") return node.id;
  return node.blockId;
}

function resolveDisplayNodeBlockIds(node: ConversationDisplayNode): readonly string[] {
  if (node.kind === "activity_group") return node.rawBlockIds;
  return [node.blockId];
}

function renderDisplayNode(
  node: ConversationDisplayNode,
  detailMode: ConversationDetailMode,
  match?: string
) {
  if (node.kind === "activity_group" && match && node.rawBlockIds.includes(match)) {
    return (
      <div className="space-y-2">
        {node.rawBlockIds.map((id) => (
          <StreamBlockRow key={id} blockId={id} detailMode="STEPS_COMMANDS" />
        ))}
      </div>
    );
  }
  if (node.kind === "activity_group") {
    return <TurnActivityDisclosure group={node} detailMode={detailMode} />;
  }
  return <StreamBlockRow blockId={node.blockId} detailMode={detailMode} />;
}

function resolvePendingFooter(isStreaming: boolean, hasStreamingBlock: boolean, status?: string) {
  if (!isStreaming && (status === "stopped" || status === "failed"))
    return <RunOutcome status={status} />;
  if (isStreaming && !hasStreamingBlock) {
    return <PendingAssistantStatus />;
  }
  return null;
}

function RunOutcome({ status }: { readonly status: "stopped" | "failed" }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const local = useSlice((s) =>
    s.sessions.some(
      (row) =>
        row.id === s.activeSessionId &&
        !row.sshHostId &&
        row.executionEnv !== "remote" &&
        row.revision
    )
  );
  return (
    <output className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      {status === "stopped" && t("projectTabs.statusStopped")}
      {status === "failed" && t("projectTabs.statusFailed")}
      {local && (
        <button
          type="button"
          className="rounded-full border px-2 py-1 hover:bg-accent"
          onClick={() => void dispatch({ kind: "history.action", action: "retry" })}
        >
          {t("history.rerun")}
        </button>
      )}
    </output>
  );
}

export function ChatConversationBody({
  blockIds,
  empty,
}: {
  readonly blockIds: readonly string[];
  readonly empty?: ReactNode;
}) {
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const status = useSlice(
    (s) => s.sessions.find((item) => item.id === activeSessionId)?.latestRun?.status
  );
  const isStreaming = useSlice((s) => s.isStreaming) && status !== "unknown";
  const { request, row } = useThreadApproval();
  const history = useSlice(
    (s) => s.blockDescriptorsBySession[activeSessionId] ?? EMPTY_DESCRIPTORS
  );
  let descriptors = history;
  if (replacesTool(request, history.at(-1))) descriptors = history.slice(0, -1);
  const detailMode = useSlice((s) => s.conversationDetailMode);
  const turnDurationMsByTurnId = useSlice((s) => s.turnDurationMsByTurnId);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const match = useSlice((s) => {
    const find = s.findBySession[s.activeSessionId];
    return find?.hits[find.index]?.blockId;
  });
  const waiting = useConversationHistory(activeSessionId);

  if (descriptors.length === 0 && !isStreaming) {
    return (
      <>
        <ConversationFindBar viewport={viewportRef} />
        {waiting && <HistoryBoundary viewportRef={viewportRef} />}
        {!waiting && (empty ?? <ChatEmptyStage />)}
        <div className="solir-thread-column">{row}</div>
      </>
    );
  }

  const hasStreamingBlock = descriptors.some((blk) => blk.streaming);
  const displayNodes = buildConversationDisplayNodes(
    descriptors,
    detailMode,
    isStreaming,
    turnDurationMsByTurnId
  );

  return (
    <div key={activeSessionId} className="solir-chat-stage relative flex min-h-0 flex-1 flex-col">
      <ConversationFindBar viewport={viewportRef} />
      <AutoScrollViewport
        streaming={isStreaming}
        viewportRef={viewportRef}
        className="min-h-0 flex-1"
      >
        <div className="solir-thread-column pt-3 pb-6">
          <HistoryBoundary viewportRef={viewportRef} />
          <VirtualizedMessageList
            items={displayNodes}
            viewportRef={viewportRef}
            getItemKey={resolveDisplayNodeKey}
            getItemBlockIds={resolveDisplayNodeBlockIds}
            renderItem={(node) => (
              <>
                {renderDisplayNode(node, detailMode, match)}
                {node === displayNodes.at(-1) && row}
              </>
            )}
            footer={resolvePendingFooter(isStreaming, hasStreamingBlock, status)}
          />
          {displayNodes.length === 0 && row}
        </div>
      </AutoScrollViewport>
      <SelectionQuotePopover containerRef={viewportRef} />
      <ConversationTimelineRail blockIds={blockIds} viewportRef={viewportRef} />
    </div>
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
          <HistoryDialog />
          <ChatConversationBody blockIds={blockIds} />
          <ComposerPortalDock />
          <TaskDock />
          <NativeComponentSlot
            id="solir.composer"
            mode="inline"
            className="h-0 w-full shrink-0"
            fallback={<ComposerDock />}
          />
        </>
      )}
    </div>
  );
}
