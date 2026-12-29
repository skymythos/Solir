import type { WorkspaceTabDescriptor } from "@solir/stave";
import {
  Button,
  WorkbenchTabBody,
  useStaveGraph,
  useI18n,
  useSlice,
  resolveTabLabel,
} from "@solir/ui-react";

export function DetachedTabView({ tab }: { readonly tab: WorkspaceTabDescriptor }) {
  const { restoreTab } = useStaveGraph().desktop;
  const { t } = useI18n();
  const activeBrowserTitle = useSlice((s) => {
    const active = s.browserTabs.find((item) => item.tabId === s.activeBrowserTabId);
    return active?.title || active?.url;
  });

  const title = resolveTabLabel(tab, activeBrowserTitle, t);

  const handleRedock = () => {
    void restoreTab?.(tab.id);
  };

  return (
    <section
      data-testid="solir-detached-tab-view"
      data-tab-id={tab.id}
      data-tab-kind={tab.kind}
      aria-label={title}
      className="flex h-screen w-screen min-w-0 flex-col overflow-hidden bg-card text-foreground"
    >
      <header
        data-testid="solir-detached-tab-header"
        data-tauri-drag-region="deep"
        className="solir-macos-drag-strip flex h-10 shrink-0 select-none items-center justify-between gap-2 border-b border-border/75 bg-card/95 pl-20 pr-3"
      >
        <span
          data-testid="solir-detached-tab-title"
          className="min-w-0 truncate text-xs font-semibold text-foreground"
        >
          {title}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="solir-detached-redock-btn"
          onClick={handleRedock}
          className="h-6 shrink-0 px-2.5 text-[11px]"
        >
          {t("workbench.redockTab")}
        </Button>
      </header>
      <WorkbenchTabBody tab={tab} />
    </section>
  );
}
