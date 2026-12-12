import { useState } from "react";
import type { AutomationSummary, WorkspaceProject } from "@solir/protocol";
import { History, Pencil, Play, Plus, Sparkles, Trash2, Workflow } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea, Switch } from "../ui/primitives";
import {
  AutomationCardMeta,
  AutomationRunHistoryDrawer,
  normalizeTriggerKind,
} from "./AutomationRunHistoryDrawer";

function resolveEnabledTone(enabled: boolean): string {
  if (enabled) return "text-[var(--ok)]";
  return "text-muted-foreground";
}

function resolveEnabledKey(
  enabled: boolean
): "automation.enabledLabel" | "automation.disabledLabel" {
  if (enabled) return "automation.enabledLabel";
  return "automation.disabledLabel";
}

function resolveHistoryVariant(open: boolean): "secondary" | "ghost" {
  if (open) return "secondary";
  return "ghost";
}

function AutomationCardFooter(props: {
  readonly item: AutomationSummary;
  readonly historyOpen: boolean;
  readonly onToggleHistory: (automationId: string) => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { item, historyOpen, onToggleHistory } = props;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
      <span className="text-xs tabular-nums text-muted-foreground">
        {t("automation.lastRunPrefix")} {item.lastRunAt ?? t("automation.neverRun")}
      </span>
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant={resolveHistoryVariant(historyOpen)}
          aria-pressed={historyOpen}
          onClick={() => onToggleHistory(item.id)}
        >
          <History className="size-3.5" />
          <span>{t("automation.historyToggle")}</span>
        </Button>
        <Button
          size="sm"
          variant="default"
          onClick={() => void dispatch({ kind: "automation.run", automationId: item.id })}
        >
          <Play className="size-3.5" />
          <span>{t("automation.runAction")}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("automation.editAction")}
          onClick={() =>
            void dispatch({ kind: "ui.setAutomationEditor", open: true, automationId: item.id })
          }
        >
          <Pencil className="size-3.5" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("automation.deleteAction")}
          onClick={() => void dispatch({ kind: "automation.delete", automationId: item.id })}
        >
          <Trash2 className="size-3.5 text-muted-foreground" />
        </Button>
      </div>
    </div>
  );
}

function AutomationCard(props: {
  readonly item: AutomationSummary;
  readonly projects: readonly WorkspaceProject[];
  readonly historyOpen: boolean;
  readonly onToggleHistory: (automationId: string) => void;
}) {
  const { item, projects, historyOpen, onToggleHistory } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const enabledTone = resolveEnabledTone(item.enabled);
  const enabledKey = resolveEnabledKey(item.enabled);

  const toggleEnabled = (enabled: boolean) =>
    void dispatch({
      kind: "automation.upsert",
      id: item.id,
      name: item.name,
      projectId: item.projectId,
      toolId: item.toolId,
      prompt: item.prompt,
      schedule: item.schedule,
      enabled,
      triggerKind: normalizeTriggerKind(item.triggerKind),
      precheckCmd: item.precheckCmd,
      maxConcurrency: item.maxConcurrency,
      wakeSettleSec: item.wakeSettleSec,
      triggerFilter: item.triggerFilter,
    });

  return (
    <div
      data-testid={`solir-automation-card-${item.id}`}
      className="flex flex-col justify-between gap-4 rounded-2xl border border-border/75 bg-card/85 p-4 transition-colors duration-150 hover:border-border-strong"
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-sans text-[14px] font-semibold tracking-[-0.01em] text-foreground">
            {item.name}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <span className={`text-xs font-medium ${enabledTone}`}>{t(enabledKey)}</span>
            <Switch aria-label={item.name} checked={item.enabled} onCheckedChange={toggleEnabled} />
          </div>
        </div>
        <AutomationCardMeta item={item} projects={projects} />
        <p className="line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">
          {item.prompt}
        </p>
      </div>
      <AutomationCardFooter
        item={item}
        historyOpen={historyOpen}
        onToggleHistory={onToggleHistory}
      />
    </div>
  );
}

function AutomationCreateButtons(props: {
  readonly onCreate: () => void;
  readonly onCreateViaChat: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <Button size="sm" variant="outline" onClick={props.onCreateViaChat}>
        <Sparkles className="size-3.5 text-primary" />
        <span>{t("automation.createViaChat")}</span>
      </Button>
      <Button size="sm" onClick={props.onCreate}>
        <Plus className="size-3.5" />
        <span>{t("automation.createButton")}</span>
      </Button>
    </>
  );
}

export function AutomationSubView() {
  const dispatch = useDispatch();
  const automations = useSlice((s) => s.automations);
  const projects = useSlice((s) => s.projects);
  const automationRunHistory = useSlice((s) => s.automationRunHistory);
  const wakeSettleUntilMs = useSlice((s) => s.automationWakeSettleUntilMs);
  const { t } = useI18n();
  const [historyAutomationId, setHistoryAutomationId] = useState<string | null>(null);
  const hasAutomations = automations.length > 0;
  const historyAutomation = automations.find((a) => a.id === historyAutomationId);

  const openCreate = () => void dispatch({ kind: "ui.setAutomationEditor", open: true });
  const createViaChat = () =>
    void dispatch({
      kind: "composer.seedDraft",
      text: t("automation.createViaChatSeed"),
      switchToChat: true,
    });

  const toggleHistory = (automationId: string) => {
    if (historyAutomationId === automationId) {
      setHistoryAutomationId(null);
      return;
    }
    setHistoryAutomationId(automationId);
    void dispatch({ kind: "automation.refreshHistory", automationId, limit: 20 });
  };

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-5 px-6 py-5 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-sans text-[20px] font-semibold tracking-[-0.02em] text-foreground">
                {t("automation.title")}
              </h1>
              {wakeSettleUntilMs > 0 && (
                <Badge variant="warn" data-testid="solir-automation-wake-settling">
                  {t("automation.wakeSettlingBadge")}
                </Badge>
              )}
            </div>
            <p className="text-[13px] text-muted-foreground">{t("automation.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasAutomations && (
              <AutomationCreateButtons onCreate={openCreate} onCreateViaChat={createViaChat} />
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void dispatch({ kind: "nav.setTab", tab: "chat" })}
            >
              {t("automation.back")}
            </Button>
          </div>
        </div>
        {!hasAutomations && (
          <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
            <Workflow className="mx-auto mb-2 size-6 text-muted-foreground" />
            <div className="text-sm font-medium text-foreground">{t("automation.emptyTitle")}</div>
            <p className="mt-1 text-xs text-muted-foreground">{t("automation.emptyDesc")}</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <AutomationCreateButtons onCreate={openCreate} onCreateViaChat={createViaChat} />
            </div>
          </div>
        )}
        {hasAutomations && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {automations.map((item) => (
              <AutomationCard
                key={item.id}
                item={item}
                projects={projects}
                historyOpen={historyAutomationId === item.id}
                onToggleHistory={toggleHistory}
              />
            ))}
          </div>
        )}
        {historyAutomation && (
          <AutomationRunHistoryDrawer
            automation={historyAutomation}
            summary={automationRunHistory[historyAutomation.id]}
            onClose={() => setHistoryAutomationId(null)}
          />
        )}
      </div>
    </ScrollArea>
  );
}
