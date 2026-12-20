import { useTranslation } from "react-i18next";
import { Maximize2, Minimize2, PanelRightClose } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { FullModeCompactComposer } from "./FullModeCompactComposer";
import { WorkbenchTabBody } from "./WorkbenchTabBody";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip";

function LayoutButton({ full }: { full: boolean }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  if (full) {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid="solir-workbench-restore-split-btn"
        aria-label={t("workbench.restoreSplitAria")}
        title={t("workbench.restoreSplit")}
        onClick={() => void dispatch({ kind: "workspace.setLayoutMode", mode: "split" })}
        className="text-muted-foreground hover:text-foreground"
      >
        <Minimize2 className="size-3.5" />
      </Button>
    );
  }
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      data-testid="solir-workbench-expand-btn"
      aria-label={t("workbench.expandFullAria")}
      title={t("workbench.expandFullAria")}
      onClick={() => void dispatch({ kind: "workspace.setLayoutMode", mode: "full" })}
    >
      <Maximize2 className="size-3.5" />
    </Button>
  );
}

export function WorkbenchPanel() {
  const dispatch = useDispatch();
  const { t } = useTranslation("native");
  const full = useSlice((s) => s.workspaceLayoutMode === "full");
  const tab = useSlice((s) => s.workspaceTabs.find((entry) => entry.id === s.activeWorkspaceTabId));
  const viewKey = useSlice((s) => s.sessionViewKey);
  if (!tab) return null;
  let panelId = "solir-split-workbench";
  let closeId = "solir-workbench-close-split-btn";
  if (full) {
    panelId = "solir-full-workbench";
    closeId = "solir-workbench-close-full-btn";
  }
  const actions = (
    <div className="flex items-center gap-0.5">
      <LayoutButton full={full} />
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid={closeId}
        aria-label={t("workbench.closeAria")}
        title={t("workbench.closeAria")}
        onClick={() => void dispatch({ kind: "workspace.setLayoutMode", mode: "chat" })}
        className="text-muted-foreground hover:text-foreground"
      >
        <PanelRightClose className="size-3.5" />
      </Button>
    </div>
  );
  return (
    <section
      data-testid={panelId}
      aria-label={t("workbench.title")}
      className="flex h-full w-full min-w-0 flex-col overflow-hidden bg-card"
    >
      <WorkspaceTabStrip trailingActions={actions} />
      <WorkbenchTabBody key={JSON.stringify([viewKey, tab.id])} tab={tab} />
      {full && tab.kind !== "sidechat" && <FullModeCompactComposer />}
    </section>
  );
}
