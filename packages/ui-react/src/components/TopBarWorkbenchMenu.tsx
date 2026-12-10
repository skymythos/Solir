import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Columns2, LayoutGrid, Maximize2, MessageSquare, PanelRight } from "lucide-react";
import type { WorkspaceLayoutMode } from "@solir/protocol";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { SessionOverviewCard } from "./SessionOverviewCard";

const LAYOUT_LABEL_KEY: Readonly<Record<WorkspaceLayoutMode, MessageKey>> = {
  chat: "layout.modeChat",
  split: "layout.modeSplit",
  full: "layout.modeFull",
};

function renderLayoutIcon(mode: WorkspaceLayoutMode) {
  if (mode === "chat") return <MessageSquare className="size-3" />;
  if (mode === "full") return <Maximize2 className="size-3" />;
  return <Columns2 className="size-3" />;
}

function menuToggleClass(active: boolean): string {
  if (active) return "bg-card text-foreground shadow-xs";
  return "text-muted-foreground hover:bg-secondary/80 hover:text-foreground";
}

export function TopBarWorkbenchMenu() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const sideChatOpen = useSlice((s) => s.sideChatOpen);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);
  const hasPendingApproval = useSlice((s) =>
    Object.values(s.approvalsById).some((a) => a.status === "pending")
  );
  const [open, setOpen] = useState(false);

  const toggleSplitPane = () => {
    if (sideChatOpen && !workbenchOpen) {
      void dispatch({ kind: "ui.toggleSideChat" });
      return;
    }
    void dispatch({ kind: "ui.toggleWorkbench" });
  };

  return (
    <div className="relative flex items-center gap-0.5">
      <button
        type="button"
        data-testid="solir-layout-cycle-btn"
        aria-label={t("layout.cycleAria")}
        title={t("layout.cycleAria")}
        onClick={() => void dispatch({ kind: "workspace.cycleLayoutMode" })}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
      >
        {renderLayoutIcon(layoutMode)}
        <span className="hidden sm:inline">{t(LAYOUT_LABEL_KEY[layoutMode])}</span>
      </button>

      <button
        type="button"
        aria-label={t("sessionOverview.title")}
        aria-expanded={open}
        aria-haspopup="menu"
        title={t("sessionOverview.title")}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          "relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-xs font-medium transition-colors",
          menuToggleClass(open)
        )}
      >
        <LayoutGrid className="size-3.5" />
        {hasPendingApproval && (
          <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--warn)]" />
        )}
      </button>

      <button
        type="button"
        aria-label={tNat("native:toolbar.workbenchAria")}
        title={t("nav.workbench")}
        onClick={toggleSplitPane}
        className={cn(
          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-xs font-medium transition-colors",
          menuToggleClass(workbenchOpen || sideChatOpen)
        )}
      >
        <PanelRight className="size-3.5" />
      </button>

      {open && (
        <div className="absolute top-full right-0 z-50 mt-2">
          <SessionOverviewCard />
        </div>
      )}
    </div>
  );
}
