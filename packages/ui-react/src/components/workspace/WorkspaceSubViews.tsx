// Secondary Primary-Tab Views (ChatMainCanvas, Employees, Automation, Market)
import { Bot, Package, Workflow } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { AutoScrollViewport } from "../../primitives/AutoScrollViewport";
import { StreamBlockRow } from "../StreamBlockRow";
import { ComposerDock } from "../ComposerDock";
import { ChatEmptyStage } from "./ChatEmptyStage";
import { ProjectSessionTabBar } from "./ProjectSessionTabBar";
import { ProjectTasksOverviewPanel } from "./ProjectTasksOverviewPanel";
import { useProjectViewSnapshot } from "./projectViewMode";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";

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
  const isStreaming = useSlice((s) => s.isStreaming);
  const hasStreamingBlock = useSlice((s) =>
    blockIds.some((id) => Boolean(s.blocksById[id]?.streaming))
  );
  if (blockIds.length === 0 && !isStreaming) {
    return <ChatEmptyStage />;
  }
  return (
    <AutoScrollViewport className="min-h-0 flex-1">
      <div className="mx-auto w-full min-w-0 max-w-[748px] space-y-5 px-6 pt-3 pb-10">
        {blockIds.map((blockId) => (
          <StreamBlockRow key={blockId} blockId={blockId} />
        ))}
        {isStreaming && !hasStreamingBlock && <PendingAssistantStatus />}
      </div>
    </AutoScrollViewport>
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
      {showTasksOverview && activeProject ? (
        <ProjectTasksOverviewPanel project={activeProject} />
      ) : (
        <ChatConversationBody blockIds={blockIds} />
      )}
      <NativeComponentSlot id="solir.composer" mode="region" fallback={<ComposerDock />} />
    </div>
  );
}

export function EmployeesSubView() {
  const employees = useSlice((s) => s.employees);
  const { t } = useI18n();
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 sm:px-6">
        <div className="space-y-1">
          <h1 className="font-sans text-xl font-semibold text-foreground">{t("agents.title")}</h1>
          <p className="text-xs text-muted-foreground">{t("agents.subtitle")}</p>
        </div>
        {employees.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
            <Bot className="mx-auto mb-2 size-6 text-muted-foreground" />
            <div className="text-sm font-medium text-foreground">{t("agents.emptyTitle")}</div>
            <p className="mt-1 text-xs text-muted-foreground">{t("agents.emptyDesc")}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {employees.map((emp) => (
              <div key={emp.id} className="space-y-2 rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 font-sans text-sm font-semibold">
                    <Bot className="size-4 text-primary" />
                    {emp.name}
                  </span>
                  <Badge variant="ok">
                    {emp.completedCount} {t("agents.doneSuffix")}
                  </Badge>
                </div>
                <div className="font-mono text-[11px] text-primary">{emp.role}</div>
                <p className="text-xs leading-relaxed text-muted-foreground">{emp.description}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </ScrollArea>
  );
}

export function AutomationSubView() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-sans text-xl font-semibold">{t("automation.title")}</h1>
            <p className="text-xs text-muted-foreground">{t("automation.subtitle")}</p>
          </div>
          <Button size="sm" onClick={() => void dispatch({ kind: "nav.setTab", tab: "chat" })}>
            {t("automation.back")}
          </Button>
        </div>
        <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
          <Workflow className="mx-auto mb-2 size-6 text-muted-foreground" />
          <div className="text-sm font-medium text-foreground">{t("automation.emptyTitle")}</div>
          <p className="mt-1 text-xs text-muted-foreground">{t("automation.emptyDesc")}</p>
        </div>
      </div>
    </ScrollArea>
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
        <div>
          <h1 className="font-sans text-xl font-semibold">{t("market.title")}</h1>
          <p className="text-xs text-muted-foreground">{t("market.subtitle")}</p>
        </div>
        {!hasAny ? (
          <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
            <Package className="mx-auto mb-2 size-6 text-muted-foreground" />
            <div className="text-sm font-medium text-foreground">{t("market.emptyTitle")}</div>
            <p className="mt-1 text-xs text-muted-foreground">{t("market.emptyDesc")}</p>
          </div>
        ) : (
          <div className="space-y-4">
            {skills.length > 0 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {skills.map((s) => (
                  <div key={s.id} className="rounded-xl border border-border bg-card p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans text-xs font-semibold text-foreground">
                        {s.name}
                      </span>
                      <Badge variant="outline">{s.source}</Badge>
                    </div>
                    {s.desc ? (
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-muted-foreground">
                        {s.desc}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            {mcps.length > 0 ? (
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
            ) : null}
          </div>
        )}
      </div>
    </ScrollArea>
  );
}
