import type { AutomationSummary, WorkspaceProject } from "@solir/protocol";
import { Clock, Pencil, Play, Plus, Sparkles, Trash2, Workflow } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea, Switch } from "../ui/primitives";

function resolveProjectLabel(
  projectId: string | undefined,
  projects: readonly WorkspaceProject[],
  workspaceLabel: string
): string {
  if (!projectId) return workspaceLabel;
  return projects.find((p) => p.id === projectId)?.name ?? projectId;
}

function resolveEnabledVariant(enabled: boolean): "ok" | "outline" {
  if (enabled) return "ok";
  return "outline";
}

function resolveEnabledLabelKey(
  enabled: boolean
): "automation.enabledLabel" | "automation.disabledLabel" {
  if (enabled) return "automation.enabledLabel";
  return "automation.disabledLabel";
}

function AutomationCardActions({ item }: { readonly item: AutomationSummary }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
      <span className="font-mono text-[10.5px] text-muted-foreground">
        {t("automation.lastRunPrefix")} {item.lastRunAt ?? t("automation.neverRun")}
      </span>
      <div className="flex items-center gap-1">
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
            void dispatch({
              kind: "ui.setAutomationEditor",
              open: true,
              automationId: item.id,
            })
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

function AutomationCard({
  item,
  projects,
}: {
  readonly item: AutomationSummary;
  readonly projects: readonly WorkspaceProject[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const projectLabel = resolveProjectLabel(
    item.projectId,
    projects,
    t("automation.workspaceScope")
  );

  const toggleEnabled = (nextEnabled: boolean) => {
    void dispatch({
      kind: "automation.upsert",
      id: item.id,
      name: item.name,
      projectId: item.projectId,
      toolId: item.toolId,
      prompt: item.prompt,
      schedule: item.schedule,
      enabled: nextEnabled,
    });
  };

  return (
    <div
      data-testid={`solir-automation-card-${item.id}`}
      className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-4"
    >
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Workflow className="size-4 shrink-0 text-primary" />
            <span className="truncate font-sans text-sm font-semibold text-foreground">
              {item.name}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant={resolveEnabledVariant(item.enabled)}>
              {t(resolveEnabledLabelKey(item.enabled))}
            </Badge>
            <Switch aria-label={item.name} checked={item.enabled} onCheckedChange={toggleEnabled} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-secondary/50 px-2 py-0.5 font-mono text-foreground">
            <Clock className="size-3 text-muted-foreground" />
            <span>{item.schedule}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-secondary/50 px-2 py-0.5 text-foreground">
            <CliBrandIcon cliId={item.toolId} className="size-3 shrink-0" />
            <span>{resolveCliDisplayName(item.toolId)}</span>
          </span>
          <Badge variant="outline">{projectLabel}</Badge>
        </div>

        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{item.prompt}</p>
      </div>

      <AutomationCardActions item={item} />
    </div>
  );
}

function AutomationCreateButtons({
  onCreate,
  onCreateViaChat,
}: {
  readonly onCreate: () => void;
  readonly onCreateViaChat: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <Button size="sm" variant="outline" onClick={onCreateViaChat}>
        <Sparkles className="size-3.5 text-primary" />
        <span>{t("automation.createViaChat")}</span>
      </Button>
      <Button size="sm" onClick={onCreate}>
        <Plus className="size-3.5" />
        <span>{t("automation.createButton")}</span>
      </Button>
    </>
  );
}

function AutomationBody({
  automations,
  projects,
  onCreate,
  onCreateViaChat,
}: {
  readonly automations: readonly AutomationSummary[];
  readonly projects: readonly WorkspaceProject[];
  readonly onCreate: () => void;
  readonly onCreateViaChat: () => void;
}) {
  const { t } = useI18n();
  if (automations.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
        <Workflow className="mx-auto mb-2 size-6 text-muted-foreground" />
        <div className="text-sm font-medium text-foreground">{t("automation.emptyTitle")}</div>
        <p className="mt-1 text-xs text-muted-foreground">{t("automation.emptyDesc")}</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <AutomationCreateButtons onCreate={onCreate} onCreateViaChat={onCreateViaChat} />
        </div>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {automations.map((item) => (
        <AutomationCard key={item.id} item={item} projects={projects} />
      ))}
    </div>
  );
}

export function AutomationSubView() {
  const dispatch = useDispatch();
  const automations = useSlice((s) => s.automations);
  const projects = useSlice((s) => s.projects);
  const { t } = useI18n();
  const hasAutomations = automations.length > 0;

  const openCreate = () => {
    void dispatch({ kind: "ui.setAutomationEditor", open: true });
  };

  const createViaChat = () => {
    void dispatch({
      kind: "composer.seedDraft",
      text: t("automation.createViaChatSeed"),
      switchToChat: true,
    });
  };

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-sans text-xl font-semibold">{t("automation.title")}</h1>
            <p className="text-xs text-muted-foreground">{t("automation.subtitle")}</p>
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
        <AutomationBody
          automations={automations}
          projects={projects}
          onCreate={openCreate}
          onCreateViaChat={createViaChat}
        />
      </div>
    </ScrollArea>
  );
}
