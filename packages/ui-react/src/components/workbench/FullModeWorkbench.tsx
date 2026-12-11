import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Minimize2, PanelRightClose } from "lucide-react";
import { WORKSPACE_CHAT_HOME_TAB_ID, WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { FullModeCompactComposer } from "./FullModeCompactComposer";
import { WorkbenchTabBody } from "./WorkbenchTabBody";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip";

function resolveFullBodyPaddingClass(kind: string): string {
  if (kind === "browser" || kind === WORKSPACE_NEW_TAB_KIND) return "p-0";
  return "p-2.5";
}

export function FullModeWorkbench({ homeChatSlot }: { homeChatSlot: ReactNode }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const supportsDesktopSlots = useSlice((s) => s.capabilities.supportsLocalPty);

  const activeTab = workspaceTabs.find((tab) => tab.id === activeWorkspaceTabId) ?? null;
  const isHomeChat =
    !activeTab || !activeWorkspaceTabId || activeWorkspaceTabId === WORKSPACE_CHAT_HOME_TAB_ID;

  if (isHomeChat) {
    return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{homeChatSlot}</div>;
  }

  const trailingActions = (
    <div className="flex items-center gap-0.5">
      <Button
        variant="ghost"
        size="sm"
        data-testid="solir-workbench-restore-split-btn"
        aria-label={t("workbench.restoreSplitAria")}
        title={t("workbench.restoreSplitAria")}
        onClick={() => void dispatch({ kind: "workspace.setLayoutMode", mode: "split" })}
        className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <Minimize2 className="size-3" />
        <span>{t("workbench.restoreSplit")}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid="solir-workbench-close-full-btn"
        aria-label={tNat("native:workbench.closeAria")}
        title={tNat("native:workbench.closeAria")}
        onClick={() => void dispatch({ kind: "workspace.setLayoutMode", mode: "chat" })}
        className="text-muted-foreground hover:text-foreground"
      >
        <PanelRightClose className="size-3.5" />
      </Button>
    </div>
  );

  return (
    <div
      data-testid="solir-full-workbench"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <WorkspaceTabStrip trailingActions={trailingActions} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          className={`flex min-h-0 flex-1 flex-col overflow-hidden ${resolveFullBodyPaddingClass(activeTab.kind)}`}
        >
          <WorkbenchTabBody
            tab={activeTab}
            supportsDesktopSlots={supportsDesktopSlots}
            onCloseSideChat={() =>
              void dispatch({ kind: "workspaceTab.close", tabId: activeTab.id })
            }
          />
        </div>
        <FullModeCompactComposer />
      </div>
    </div>
  );
}
