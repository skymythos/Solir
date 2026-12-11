import { useTranslation } from "react-i18next";
import { Maximize2, PanelRightClose } from "lucide-react";
import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { WorkbenchTabBody } from "./WorkbenchTabBody";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip";

export { FullModeWorkbench } from "./FullModeWorkbench";

function resolveActiveWorkbenchTab(
  tabs: readonly WorkspaceTabDescriptor[],
  activeTabId: string,
  fallbackKind: string
): WorkspaceTabDescriptor {
  const matched = tabs.find((tab) => tab.id === activeTabId);
  if (matched) return matched;
  const first = tabs[0];
  if (first) return first;
  return {
    id: "tab-new-1",
    kind: fallbackKind || WORKSPACE_NEW_TAB_KIND,
    title: "",
    order: 0,
    isPreview: false,
  };
}

function resolveBodyPaddingClass(kind: string): string {
  if (kind === "browser" || kind === WORKSPACE_NEW_TAB_KIND) return "p-0";
  return "p-2.5";
}

export function WorkbenchPanel({ onClose }: { onClose: () => void }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const supportsDesktopSlots = useSlice((s) => s.capabilities.supportsLocalPty);

  const activeTab = resolveActiveWorkbenchTab(
    workspaceTabs,
    activeWorkspaceTabId,
    WORKSPACE_NEW_TAB_KIND
  );

  const handleExpandFull = () => {
    if (workspaceTabs.length > 0) {
      void dispatch({ kind: "workspaceTab.select", tabId: activeTab.id, layoutMode: "full" });
      return;
    }
    void dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        ...activeTab,
        title: activeTab.title || t("tabs.newTab"),
        projectId: activeProjectId ?? undefined,
      },
      activate: true,
      layoutMode: "full",
    });
  };

  const handleCloseSideChat = () => {
    void dispatch({ kind: "workspaceTab.close", tabId: activeTab.id });
  };

  const trailingActions = (
    <div className="flex items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid="solir-workbench-expand-btn"
        aria-label={t("workbench.expandFullAria")}
        title={t("workbench.expandFullAria")}
        onClick={handleExpandFull}
      >
        <Maximize2 className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={tNat("native:workbench.closeAria")}
        title={tNat("native:workbench.closeAria")}
        onClick={onClose}
        className="text-muted-foreground hover:text-foreground"
      >
        <PanelRightClose className="size-3.5" />
      </Button>
    </div>
  );

  return (
    <section
      aria-label={tNat("native:workbench.title")}
      className="flex h-full w-full min-w-0 flex-col overflow-hidden bg-background"
    >
      <WorkspaceTabStrip trailingActions={trailingActions} />
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden ${resolveBodyPaddingClass(activeTab.kind)}`}
      >
        <WorkbenchTabBody
          tab={activeTab}
          supportsDesktopSlots={supportsDesktopSlots}
          onCloseSideChat={handleCloseSideChat}
        />
      </div>
    </section>
  );
}
