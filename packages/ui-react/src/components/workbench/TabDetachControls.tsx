import { ContextMenuItem } from "../ui/context-menu";
import {
  detachedReviewTarget,
  type WorkspaceTabDescriptor,
  detachedTabId,
  protectedFile,
} from "@solir/stave";
import { PictureInPicture2, RotateCcw } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";

type DetachProps = {
  readonly tab: WorkspaceTabDescriptor;
  readonly label: string;
  readonly inMenu?: boolean;
  readonly isDetached: boolean;
};
export function TabDetachControls(props: DetachProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const graph = useStaveGraph();
  const dirty = useSlice((s) => protectedFile(s, props.tab.id));
  const sessionId = useSlice((s) => s.activeSessionId);
  const projectId = useSlice((s) => s.activeProjectId);
  const tabId = detachedTabId(sessionId, props.tab.id);
  const bridge = graph.desktop;
  if (props.inMenu && props.isDetached)
    return (
      <ContextMenuItem onSelect={() => void bridge.restoreTab?.(tabId)}>
        <RotateCcw className="size-4" />
        {t("workbench.restoreWindow")}
      </ContextMenuItem>
    );
  if (props.isDetached) {
    return (
      <>
        <span
          data-testid={`solir-workspace-tab-detached-badge-${props.tab.id}`}
          className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-primary"
        >
          {t("workbench.detachedBadge")}
        </span>
        <button
          type="button"
          data-testid={`solir-workspace-restore-tab-${props.tab.id}`}
          aria-label={t("workbench.restoreWindow")}
          title={t("workbench.restoreWindow")}
          onClick={() => {
            void bridge.restoreTab?.(tabId);
          }}
          className="inline-flex h-4 shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-[10px] font-medium text-primary hover:bg-background/80"
        >
          <RotateCcw className="size-2.5" />
          <span>{t("workbench.restoreWindow")}</span>
        </button>
      </>
    );
  }
  const { kind, targetId } = props.tab;
  if (!bridge.detachTab || !["terminal", "files", "diff", "browser"].includes(kind)) return null;
  if (dirty || (["terminal", "browser"].includes(kind) && !targetId)) return null;
  const detach = async () => {
    const title = props.label || props.tab.title.trim();
    const ok = await bridge
      .detachTab?.({
        tabId,
        kind,
        title,
        sessionId,
        projectId: projectId ?? undefined,
        targetId: detachedReviewTarget(props.tab),
      })
      .catch(() => false);
    if (!ok) return;
    const state = graph.getState();
    const current = state.workspaceTabs.find((item) => item.id === props.tab.id);
    if (
      sessionId !== state.activeSessionId ||
      !current ||
      current.targetId !== targetId ||
      protectedFile(state, props.tab.id)
    ) {
      await bridge.restoreTab?.(tabId);
      return;
    }
    await dispatch({ kind: "workspaceTab.promote", tabId: props.tab.id });
    await dispatch({ kind: "window.setTabDetached", tabId, detached: true });
  };
  if (props.inMenu)
    return (
      <ContextMenuItem onSelect={() => void detach()}>
        <PictureInPicture2 className="size-4" />
        {t("workbench.detachWindow")}
      </ContextMenuItem>
    );
  return (
    <button
      type="button"
      aria-label={t("workbench.detachWindow")}
      title={t("workbench.detachWindow")}
      data-testid={`solir-workspace-detach-tab-${props.tab.id}`}
      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
      onClick={() => void detach()}
    >
      <PictureInPicture2 className="size-2.5" />
    </button>
  );
}
