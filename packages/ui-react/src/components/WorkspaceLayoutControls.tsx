import { SummaryToggle } from "./ui/OverviewControls";

import { Maximize2, Minimize2, PanelRight, PanelRightClose } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n, type TranslateFn } from "../i18n";
import { workspaceTabViewMode } from "../lib/adeShortcuts";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";

export function tabCountLabel(t: TranslateFn, count: number) {
  if (count === 1) return t("tabs.listOne");
  return t("tabs.list", { count });
}

function FullViewButton() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const mode = useSlice(workspaceTabViewMode);
  const empty = useSlice((state) => state.workspaceTabs.length === 0);
  let label = t("workbench.expandFullAria");
  if (empty) label = t("workbench.newFullView");
  let title = label;
  let Icon = Maximize2;
  let testId = "solir-workbench-expand-btn";
  if (mode === "split") {
    label = t("workbench.restoreSplitAria");
    title = t("workbench.restoreSplit");
    Icon = Minimize2;
    testId = "solir-workbench-restore-split-btn";
  }
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      data-testid={testId}
      aria-label={label}
      aria-pressed={mode === "split"}
      title={title}
      onClick={() => void dispatch({ kind: "workspace.setLayoutMode", mode })}
      className="text-muted-foreground hover:text-foreground"
    >
      <Icon className="size-3.5" />
    </Button>
  );
}

function WorkspaceLayoutControls() {
  const { t } = useI18n();
  const { t: native } = useTranslation("native");
  const dispatch = useDispatch();
  const tabs = useSlice((s) => s.workspaceTabs);
  const open = useSlice(
    (s) => s.workbenchOpen && s.workspaceTabs.some((tab) => tab.id === s.activeWorkspaceTabId)
  );
  const full = useSlice((s) => s.workspaceLayoutMode === "full");
  const count = tabs.length;
  let description: string | undefined;
  if (count > 1 || (count === 1 && tabs[0]?.kind !== WORKSPACE_NEW_TAB_KIND))
    description = tabCountLabel(t, count);
  let label = t("tabs.show");
  let testId = "solir-workbench-show-btn";
  let Icon = PanelRight;
  if (!count) label = native("toolbar.workbenchAria");
  if (open) {
    Icon = PanelRightClose;
    testId = "solir-workbench-close-split-btn";
    label = t("tabs.hide");
  }
  if (open && full) {
    testId = "solir-workbench-close-full-btn";
    label = native("workbench.closeAria");
  }
  const toggle = () => {
    if (open) return void dispatch({ kind: "workspace.setLayoutMode", mode: "chat" });
    void dispatch({ kind: "workspace.setLayoutMode", mode: "split" });
  };
  return (
    <>
      <FullViewButton />
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid={testId}
        aria-label={label}
        aria-description={description}
        aria-pressed={open}
        title={label}
        onClick={toggle}
        className="text-muted-foreground hover:text-foreground"
      >
        <Icon className="size-4" />
      </Button>
    </>
  );
}

export function TopBarWorkbenchMenu() {
  return (
    <div className="relative flex items-center gap-0.5">
      <SummaryToggle />
      <WorkspaceLayoutControls />
    </div>
  );
}
