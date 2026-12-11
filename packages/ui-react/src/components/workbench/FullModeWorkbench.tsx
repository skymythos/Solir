import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Minimize2, X } from "lucide-react";
import { WORKSPACE_CHAT_HOME_TAB_ID } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { FullModeCompactComposer } from "./FullModeCompactComposer";
import { WorkbenchTabBody } from "./WorkbenchTabBody";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip";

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
        className="[html[data-solir-native-chrome='macos']_&]:hidden"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );

  return (
    <div
      data-testid="solir-full-workbench"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <WorkspaceTabStrip trailingActions={trailingActions} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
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
