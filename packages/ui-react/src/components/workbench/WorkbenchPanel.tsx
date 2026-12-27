import { CloseSideChatDialog } from "./CloseSideChatDialog";
import { useState } from "react";
import { TabAccessoryTarget } from "../ui/TabAccessory";
import { useTranslation } from "react-i18next";
import { useSlice } from "../../primitives/StaveContext";
import { floatingBrowser } from "../../lib/floatingBrowser";
import { FullModeCompactComposer } from "./FullModeCompactComposer";
import { WorkbenchTabBody } from "./WorkbenchTabBody";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip";

export function WorkbenchPanel() {
  const [accessory, setAccessory] = useState<HTMLDivElement | null>(null);
  const { t } = useTranslation("native");
  const inBrowser = useSlice(floatingBrowser);
  const full = useSlice((s) => s.workspaceLayoutMode === "full");
  const tab = useSlice((s) => s.workspaceTabs.find((entry) => entry.id === s.activeWorkspaceTabId));
  const viewKey = useSlice((s) => s.sessionViewKey);
  if (!tab) return null;
  let panelId = "solir-split-workbench";
  if (full) panelId = "solir-full-workbench";
  return (
    <section
      data-testid={panelId}
      aria-label={t("workbench.title")}
      className="flex h-full w-full min-w-0 flex-col overflow-hidden bg-card"
    >
      <CloseSideChatDialog />
      <WorkspaceTabStrip key={viewKey} actionsRef={setAccessory} />
      <TabAccessoryTarget value={accessory}>
        <WorkbenchTabBody key={JSON.stringify([viewKey, tab.id])} tab={tab} />
      </TabAccessoryTarget>
      {full && !inBrowser && tab.kind !== "sidechat" && <FullModeCompactComposer />}
    </section>
  );
}
