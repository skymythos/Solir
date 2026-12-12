import type { StreamBlock } from "@solir/protocol";
import { LayoutGrid } from "lucide-react";
import { useI18n } from "../../i18n";
import { useA2uiSurface, useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { renderA2uiNode } from "./a2uiCatalogRegistry";
import type { A2uiRenderContext } from "./a2uiHelpers";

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

export function A2uiSurfaceBlock({ block }: { readonly block: StreamBlock }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const view = useA2uiSurface(block.id);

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

  const ctx: A2uiRenderContext = {
    sessionId: block.sessionId,
    blockId: block.id,
    snapshot,
    submitting: view.submitting,
    dispatch,
    t,
    renderChild: (id, depth, scopePath) => renderA2uiNode(ctx, id, depth, scopePath),
  };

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
