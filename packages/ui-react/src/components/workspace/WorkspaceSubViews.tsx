import { useRef } from "react";
import { Package } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { AutoScrollViewport } from "../../primitives/AutoScrollViewport";
import { StreamBlockRow } from "../StreamBlockRow";
import { ComposerDock } from "../ComposerDock";
import { SelectionQuotePopover } from "../SelectionQuotePopover";
import { ChatEmptyStage } from "./ChatEmptyStage";
import { ConversationTimelineRail } from "./ConversationTimelineRail";
import { OrchestrationStatusStrip } from "./OrchestrationStatusStrip";
import { ProjectSessionTabBar } from "./ProjectSessionTabBar";
import { ProjectTasksOverviewPanel } from "./ProjectTasksOverviewPanel";
import { useProjectViewSnapshot } from "./projectViewMode";
import { Badge } from "../ui/badge";
import { ScrollArea } from "../ui/primitives";

export { AutomationSubView } from "./AutomationSubView";
export { EmployeesSubView } from "./EmployeesSubView";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);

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

function ChatConversationBody({ blockIds }: { readonly blockIds: readonly string[] }) {
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const isStreaming = useSlice((s) => s.isStreaming);
  const hasStreamingBlock = useSlice((s) =>
    blockIds.some((id) => Boolean(s.blocksById[id]?.streaming))
  );
  const viewportRef = useRef<HTMLDivElement | null>(null);
  if (blockIds.length === 0 && !isStreaming) {
    return <ChatEmptyStage />;
  }
  return (
    <div className="solir-chat-stage relative flex min-h-0 flex-1 flex-col">
      <AutoScrollViewport viewportRef={viewportRef} className="min-h-0 flex-1">
        <div className="mx-auto w-full min-w-0 max-w-[748px] space-y-5 px-6 pt-3 pb-10">
          {blockIds.map((blockId) => (
            <StreamBlockRow key={blockId} blockId={blockId} />
          ))}
          {isStreaming && !hasStreamingBlock && <PendingAssistantStatus />}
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
          <OrchestrationStatusStrip />
          <ChatConversationBody blockIds={blockIds} />
          <NativeComponentSlot id="solir.composer" mode="region" fallback={<ComposerDock />} />
        </>
      )}
    </div>
  );
}

export function MarketSubView() {
  const { t } = useI18n();
  const skills = useSlice((s) => s.skills);
  const mcps = useSlice((s) => s.mcpServers);
  const hasAny = skills.length > 0 || mcps.length > 0;

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-5 px-4 py-4 sm:px-6">
        <h1 className="font-sans text-xl font-semibold">{t("market.title")}</h1>
        {!hasAny && (
          <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
            <Package className="mx-auto mb-2 size-6 text-muted-foreground" />
            <div className="text-sm font-medium text-foreground">{t("market.emptyTitle")}</div>
            <p className="mt-1 text-xs text-muted-foreground">{t("market.emptyDesc")}</p>
          </div>
        )}
        {hasAny && (
          <div className="space-y-4">
            {skills.length > 0 && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {skills.map((s) => (
                  <div key={s.id} className="rounded-xl border border-border bg-card p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans text-xs font-semibold text-foreground">
                        {s.name}
                      </span>
                      <Badge variant="outline">{s.source}</Badge>
                    </div>
                    {s.desc && (
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-muted-foreground">
                        {s.desc}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
            {mcps.length > 0 && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {mcps.map((m) => (
                  <div key={m.id} className="rounded-xl border border-border bg-card p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans text-xs font-semibold text-foreground">
                        {m.name}
                      </span>
                      <Badge variant="outline">{m.source ?? m.sourceType}</Badge>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                      {m.url ?? m.command ?? m.sourceType}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ScrollArea>
  );
}
