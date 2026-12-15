import { useRef } from "react";
import type { BlockStructuralDescriptor, ConversationDetailMode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import {
  buildConversationDisplayNodes,
  type ConversationDisplayNode,
} from "../../lib/turnActivityModel";
import { useSlice } from "../../primitives/StaveContext";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { AutoScrollViewport } from "../../primitives/AutoScrollViewport";
import { VirtualizedMessageList } from "../../primitives/VirtualizedMessageList";
import { StreamBlockRow } from "../StreamBlockRow";
import { TurnActivityDisclosure } from "../TurnActivityDisclosure";
import { ComposerDock } from "../ComposerDock";
import { ComposerPortalDock } from "../portal/ComposerPortalDock";
import { SelectionQuotePopover } from "../SelectionQuotePopover";
import { ChatEmptyStage } from "./ChatEmptyStage";
import { ConversationTimelineRail } from "./ConversationTimelineRail";
import { OrchestrationStatusStrip } from "./OrchestrationStatusStrip";
import { ProjectSessionTabBar } from "./ProjectSessionTabBar";
import { ProjectTasksOverviewPanel } from "./ProjectTasksOverviewPanel";
import { SessionIntegrationBar } from "./SessionIntegrationBar";
import { useProjectViewSnapshot } from "./projectViewMode";

export { AutomationSubView } from "./AutomationSubView";
export { EmployeesSubView } from "./EmployeesSubView";
export { MarketSubView } from "./MarketSubView";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);
const EMPTY_DESCRIPTORS: readonly BlockStructuralDescriptor[] = Object.freeze([]);

function resolvePendingLabel(selectedModel: string, selectedCli: string): string {
  if (selectedModel) return selectedModel;
  if (selectedCli) return selectedCli;
  return "Solir";
}

function PendingAssistantStatus() {
  const { t } = useI18n();
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedCli = useSlice((s) => s.selectedCli);
  const label = resolvePendingLabel(selectedModel, selectedCli);

  return (
    <article
      data-testid="solir-chat-thinking-indicator"
      className="w-full min-w-0 max-w-full space-y-2 py-1"
    >
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/75 px-2.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
          <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
          <span>{label}</span>
        </span>
      </div>
      <div className="flex items-center gap-2 py-0.5 text-[13px] text-muted-foreground">
        <span className="inline-flex items-center gap-1" aria-hidden="true">
          <span className="size-1.5 animate-pulse rounded-full bg-primary/75" />
          <span className="size-1.5 animate-pulse rounded-full bg-primary/50 [animation-delay:150ms]" />
          <span className="size-1.5 animate-pulse rounded-full bg-primary/30 [animation-delay:300ms]" />
        </span>
        <span>{t("stream.thinkingIndicator")}</span>
      </div>
    </article>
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

function renderDisplayNode(node: ConversationDisplayNode, detailMode: ConversationDetailMode) {
  if (node.kind === "activity_group") {
    return <TurnActivityDisclosure group={node} detailMode={detailMode} />;
  }
  return <StreamBlockRow blockId={node.blockId} detailMode={detailMode} />;
}

function resolvePendingFooter(isStreaming: boolean, hasStreamingBlock: boolean) {
  if (isStreaming && !hasStreamingBlock) {
    return <PendingAssistantStatus />;
  }
  return null;
}

function ChatConversationBody({ blockIds }: { readonly blockIds: readonly string[] }) {
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const isStreaming = useSlice((s) => s.isStreaming);
  const descriptors = useSlice(
    (s) => s.blockDescriptorsBySession[activeSessionId] ?? EMPTY_DESCRIPTORS
  );
  const detailMode = useSlice((s) => s.conversationDetailMode);
  const turnDurationMsByTurnId = useSlice((s) => s.turnDurationMsByTurnId);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  if (descriptors.length === 0 && !isStreaming) {
    return <ChatEmptyStage />;
  }

  const hasStreamingBlock = descriptors.some((blk) => blk.streaming);
  const displayNodes = buildConversationDisplayNodes(
    descriptors,
    detailMode,
    isStreaming,
    turnDurationMsByTurnId
  );

  return (
    <div className="solir-chat-stage relative flex min-h-0 flex-1 flex-col">
      <AutoScrollViewport viewportRef={viewportRef} className="min-h-0 flex-1">
        <div className="mx-auto w-full min-w-0 max-w-[748px] px-6 pt-3 pb-10">
          <VirtualizedMessageList
            items={displayNodes}
            viewportRef={viewportRef}
            getItemKey={resolveDisplayNodeKey}
            getItemBlockIds={resolveDisplayNodeBlockIds}
            renderItem={(node) => renderDisplayNode(node, detailMode)}
            footer={resolvePendingFooter(isStreaming, hasStreamingBlock)}
          />
        </div>
      </AutoScrollViewport>
      <SelectionQuotePopover containerRef={viewportRef} />
      <ConversationTimelineRail
        key={activeSessionId}
        blockIds={blockIds}
        viewportRef={viewportRef}
      />
    </div>
  );
}

export function ChatMainCanvas() {
  const blockIds = useSlice((s) => s.blockIdsBySession[s.activeSessionId] ?? EMPTY_BLOCK_IDS);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);
  const { tasksOverviewOpen } = useProjectViewSnapshot();
  const activeProject = projects.find((p) => p.id === activeProjectId);
  const showTasksOverview = Boolean(activeProject && tasksOverviewOpen);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {activeProject && <ProjectSessionTabBar project={activeProject} />}
      {showTasksOverview && activeProject && <ProjectTasksOverviewPanel project={activeProject} />}
      {!showTasksOverview && (
        <>
          <SessionIntegrationBar />
          <OrchestrationStatusStrip />
          <ChatConversationBody blockIds={blockIds} />
          <ComposerPortalDock />
          <NativeComponentSlot id="solir.composer" mode="region" fallback={<ComposerDock />} />
        </>
      )}
    </div>
  );
}
