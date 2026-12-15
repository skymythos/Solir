import { useState, type ReactNode } from "react";
import type { StreamBlock } from "@solir/protocol";
import {
  parseA2uiNDJSON,
  reduceA2uiMessages,
  setPointerValue,
  type A2uiSurfaceSnapshot,
  type A2uiSurfaceViewState,
  type IntentDispatcher,
  type JsonObject,
} from "@solir/stave";
import { LayoutGrid } from "lucide-react";
import { useI18n } from "../../i18n";
import { useA2uiSurface, useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { renderA2uiNode } from "./a2uiCatalogRegistry";
import type { A2uiRenderContext } from "./a2uiHelpers";

export interface A2uiSurfaceBlockProps {
  readonly block: StreamBlock;
  readonly inlineSurfaceJson?: string;
  readonly submitting?: boolean;
  readonly lastSubmittedAction?: string | null;
  readonly embedded?: boolean;
  readonly onAction?: (actionName: string, context: JsonObject) => void;
}

interface LocalSurfaceOverride {
  readonly raw: string;
  readonly dataModel: JsonObject;
}

interface InlineSurfaceViewArgs {
  readonly raw: string;
  readonly localData: LocalSurfaceOverride | null;
  readonly submitting: boolean;
  readonly lastSubmittedAction: string | null;
}

interface SurfaceDispatchArgs {
  readonly inlineSurfaceJson?: string;
  readonly dataModel: JsonObject;
  readonly onSetLocalData: (next: LocalSurfaceOverride) => void;
  readonly onAction?: (actionName: string, context: JsonObject) => void;
  readonly fallbackDispatch: IntentDispatcher["dispatch"];
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function parseInlineSurfaceView(args: InlineSurfaceViewArgs): A2uiSurfaceViewState {
  try {
    const messages = parseA2uiNDJSON(args.raw);
    const base = reduceA2uiMessages(null, messages);
    let snapshot: A2uiSurfaceSnapshot | null = base;
    if (base && args.localData && args.localData.raw === args.raw) {
      snapshot = { ...base, dataModel: args.localData.dataModel };
    }
    return {
      snapshot,
      loading: false,
      submitting: args.submitting,
      lastSubmittedAction: args.lastSubmittedAction,
      error: null,
    };
  } catch (err) {
    return {
      snapshot: null,
      loading: false,
      submitting: false,
      lastSubmittedAction: args.lastSubmittedAction,
      error: formatErrorMessage(err),
    };
  }
}

function resolveSurfaceView(
  hubView: A2uiSurfaceViewState | undefined,
  inlineSurfaceJson: string | undefined,
  opts: Omit<InlineSurfaceViewArgs, "raw">
): A2uiSurfaceViewState | undefined {
  if (inlineSurfaceJson === undefined) return hubView;
  return parseInlineSurfaceView({ raw: inlineSurfaceJson, ...opts });
}

function createSurfaceDispatch(args: SurfaceDispatchArgs): IntentDispatcher["dispatch"] {
  if (args.inlineSurfaceJson === undefined && !args.onAction) {
    return args.fallbackDispatch;
  }
  return async (intent) => {
    if (intent.kind === "a2ui.setDataValue" && args.inlineSurfaceJson !== undefined) {
      args.onSetLocalData({
        raw: args.inlineSurfaceJson,
        dataModel: setPointerValue(args.dataModel, intent.path, intent.value),
      });
      return;
    }
    if (intent.kind === "a2ui.submitAction" && args.onAction) {
      args.onAction(intent.actionName, intent.context);
      return;
    }
    await args.fallbackDispatch(intent);
  };
}

function SurfaceStatusBadge({
  submitting,
  lastSubmittedAction,
  t,
}: {
  readonly submitting: boolean;
  readonly lastSubmittedAction: string | null;
  readonly t: A2uiRenderContext["t"];
}) {
  if (submitting) {
    return <Badge variant="default">{t("a2ui.submitting")}</Badge>;
  }
  if (lastSubmittedAction) {
    return (
      <Badge variant="ok">
        {t("a2ui.submitted")}: {lastSubmittedAction}
      </Badge>
    );
  }
  return null;
}

function renderSurfaceFallback(
  view: A2uiSurfaceViewState | undefined,
  t: A2uiRenderContext["t"]
): ReactNode | null {
  if (!view || view.loading) {
    return (
      <div className="rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-muted-foreground">
        {t("a2ui.loading")}
      </div>
    );
  }
  if (view.error) {
    return (
      <div className="rounded-xl border border-destructive/35 bg-destructive/8 px-3.5 py-2.5 text-xs text-destructive">
        {t("a2ui.invalidPayload")}: {view.error}
      </div>
    );
  }
  const snapshot = view.snapshot;
  if (!snapshot || snapshot.deleted || !snapshot.componentsById.root) {
    return (
      <div className="rounded-xl border border-border bg-secondary/45 px-3.5 py-2.5 text-xs text-muted-foreground">
        {t("a2ui.emptySurface")}
      </div>
    );
  }
  return null;
}

export function A2uiSurfaceBlock({
  block,
  inlineSurfaceJson,
  submitting = false,
  lastSubmittedAction = null,
  embedded = false,
  onAction,
}: A2uiSurfaceBlockProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const hubView = useA2uiSurface(block.id);
  const [localData, setLocalData] = useState<LocalSurfaceOverride | null>(null);

  const view = resolveSurfaceView(hubView, inlineSurfaceJson, {
    localData,
    submitting,
    lastSubmittedAction,
  });
  const fallback = renderSurfaceFallback(view, t);
  if (fallback || !view || !view.snapshot) {
    return fallback;
  }

  const snapshot = view.snapshot;
  const effectiveDispatch = createSurfaceDispatch({
    inlineSurfaceJson,
    dataModel: snapshot.dataModel,
    onSetLocalData: setLocalData,
    onAction,
    fallbackDispatch: dispatch,
  });

  const ctx: A2uiRenderContext = {
    sessionId: block.sessionId,
    blockId: block.id,
    snapshot,
    submitting: view.submitting,
    dispatch: effectiveDispatch,
    t,
    renderChild: (id, depth, scopePath) => renderA2uiNode(ctx, id, depth, scopePath),
  };

  if (embedded) {
    return (
      <section
        className="w-full min-w-0 max-w-full space-y-2 rounded-lg border border-border/70 bg-background/60 p-2.5"
        data-a2ui-surface={snapshot.surfaceId}
      >
        {renderA2uiNode(ctx, "root", 0)}
      </section>
    );
  }

  return (
    <section
      className="w-full min-w-0 max-w-full space-y-2.5 rounded-2xl border border-border bg-card/75 p-3.5"
      data-a2ui-surface={snapshot.surfaceId}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <LayoutGrid className="size-3.5 text-primary" aria-hidden="true" />
          <span>{block.title ?? t("a2ui.badge")}</span>
        </span>
        <SurfaceStatusBadge
          submitting={view.submitting}
          lastSubmittedAction={view.lastSubmittedAction}
          t={t}
        />
      </div>
      {renderA2uiNode(ctx, "root", 0)}
    </section>
  );
}
