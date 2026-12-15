import { Loader2 } from "lucide-react";
import type { PluginActionResultSummary, PluginPanelItem } from "@solir/protocol";
import { pluginActionBusyKeyOf, pluginPanelResultKey, type JsonObject } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { A2uiSurfaceBlock } from "../a2ui/A2uiSurfaceBlock";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  buildPluginSurfaceBlock,
  classifyPluginSurface,
  truncatePluginOutput,
} from "./pluginPanelSurface";

export interface PluginPanelCardProps {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly panel: PluginPanelItem;
  readonly projectId?: string | null;
  readonly showSlotBadge?: boolean;
  readonly compact?: boolean;
}

function resolveCardContainerClass(compact: boolean): string {
  if (compact) return "space-y-2 rounded-xl border border-border/80 bg-card/90 p-2.5";
  return "space-y-2.5 rounded-xl border border-border bg-card p-3.5";
}

function PluginActionStatusBadge({
  busy,
  result,
}: {
  readonly busy: boolean;
  readonly result?: PluginActionResultSummary;
}) {
  const { t } = useI18n();
  if (busy) {
    return <Badge variant="default">{t("market.pluginActionRunning")}</Badge>;
  }
  if (!result) return null;
  if (result.exitCode === 0) {
    return (
      <Badge variant="ok">
        {t("market.pluginActionExitOk", { durationMs: result.durationMs })}
      </Badge>
    );
  }
  return (
    <Badge variant="destructive">
      {t("market.pluginActionExitErr", { code: result.exitCode })}
    </Badge>
  );
}

function PluginPanelSurfaceView({
  pluginId,
  panel,
  surfaceJson,
  busy,
  onAction,
}: {
  readonly pluginId: string;
  readonly panel: PluginPanelItem;
  readonly surfaceJson?: string;
  readonly busy: boolean;
  readonly onAction: (actionName: string, context: JsonObject) => void;
}) {
  const classified = classifyPluginSurface(surfaceJson);
  if (classified.kind === "none") return null;
  if (classified.kind === "descriptor") {
    return (
      <div className="flex flex-wrap gap-1 pt-0.5">
        {classified.tags.map((tag) => (
          <Badge key={tag} variant="outline">
            {tag}
          </Badge>
        ))}
      </div>
    );
  }
  const block = buildPluginSurfaceBlock(pluginId, panel, classified.raw);
  return (
    <A2uiSurfaceBlock
      block={block}
      inlineSurfaceJson={classified.raw}
      submitting={busy}
      embedded
      onAction={onAction}
    />
  );
}

function PluginActionOutputPreview({
  pluginId,
  panelId,
  result,
}: {
  readonly pluginId: string;
  readonly panelId: string;
  readonly result?: PluginActionResultSummary;
}) {
  const { t } = useI18n();
  if (!result) return null;
  const stdout = truncatePluginOutput(result.stdout);
  const stderr = truncatePluginOutput(result.stderr);
  if (!stdout && !stderr) return null;

  return (
    <div className="space-y-1.5 pt-0.5">
      {stdout && (
        <div className="space-y-1">
          <div className="text-[10.5px] font-medium text-muted-foreground">
            {t("market.pluginActionStdout")}
          </div>
          <pre
            data-testid={`solir-plugin-stdout-${pluginId}-${panelId}`}
            className="m-0 max-h-36 overflow-auto rounded-lg border border-border/70 bg-secondary/50 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground"
          >
            {stdout}
          </pre>
        </div>
      )}
      {stderr && (
        <div className="space-y-1">
          <div className="text-[10.5px] font-medium text-destructive">
            {t("market.pluginActionStderr")}
          </div>
          <pre
            data-testid={`solir-plugin-stderr-${pluginId}-${panelId}`}
            className="m-0 max-h-36 overflow-auto rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-destructive"
          >
            {stderr}
          </pre>
        </div>
      )}
    </div>
  );
}

export function PluginPanelCard({
  pluginId,
  pluginName,
  panel,
  projectId,
  showSlotBadge = false,
  compact = false,
}: PluginPanelCardProps) {
  const dispatch = useDispatch();
  const panelKey = pluginPanelResultKey(pluginId, panel.id);
  const result = useSlice((s) => s.pluginActionResults[panelKey]);
  const busyKey = useSlice((s) => s.pluginActionBusyKey);
  const isPanelBusy = busyKey !== null && busyKey.startsWith(`${panelKey}:`);
  const resolvedProjectId = projectId ?? undefined;
  const liveSurfaceJson = result?.a2uiSurfaceJson ?? panel.a2uiSurfaceJson;

  const runAction = (action: string, payloadJson?: string) => {
    void dispatch({
      kind: "plugins.runAction",
      pluginId,
      panelId: panel.id,
      action,
      projectId: resolvedProjectId,
      payloadJson,
    });
  };

  return (
    <div
      data-testid={`solir-plugin-panel-${pluginId}-${panel.id}`}
      className={resolveCardContainerClass(compact)}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="font-sans text-xs font-semibold text-foreground">{panel.title}</div>
          <div className="font-mono text-[11px] text-muted-foreground">{pluginName}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <PluginActionStatusBadge busy={isPanelBusy} result={result} />
          {showSlotBadge && <Badge variant="outline">{panel.slot}</Badge>}
        </div>
      </div>

      {panel.summary && (
        <p className="text-xs leading-relaxed text-muted-foreground">{panel.summary}</p>
      )}

      {panel.actions.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {panel.actions.map((action) => {
            const actionBusy = busyKey === pluginActionBusyKeyOf(pluginId, panel.id, action);
            return (
              <Button
                key={action}
                type="button"
                size="sm"
                variant="secondary"
                disabled={isPanelBusy}
                aria-busy={actionBusy}
                data-testid={`solir-plugin-action-${pluginId}-${panel.id}-${action}`}
                onClick={() => runAction(action)}
              >
                {actionBusy && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                <span>{action}</span>
              </Button>
            );
          })}
        </div>
      )}

      <PluginPanelSurfaceView
        pluginId={pluginId}
        panel={panel}
        surfaceJson={liveSurfaceJson}
        busy={isPanelBusy}
        onAction={(actionName, context) => runAction(actionName, JSON.stringify(context))}
      />

      <PluginActionOutputPreview pluginId={pluginId} panelId={panel.id} result={result} />
    </div>
  );
}
