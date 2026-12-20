import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LayoutGrid, PanelRight } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { SessionOverviewCard } from "./SessionOverviewCard";

function menuToggleClass(active: boolean): string {
  if (active) return "bg-secondary text-foreground";
  return "text-muted-foreground hover:bg-secondary/80 hover:text-foreground";
}

export function TopBarWorkbenchMenu() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const hasPendingApproval = useSlice((s) =>
    Object.values(s.approvalsById).some((a) => a.status === "pending")
  );
  const [open, setOpen] = useState(false);

  return (
    <div className="relative flex items-center gap-0.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t("sessionOverview.title")}
            title={t("sessionOverview.title")}
            className={cn(
              "relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-xs font-medium transition-colors",
              menuToggleClass(open)
            )}
          >
            <LayoutGrid className="size-4" />
            {hasPendingApproval && (
              <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--warn)]" />
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="solir-thin-scroll max-h-[var(--radix-popover-content-available-height)] w-auto overflow-y-auto rounded-2xl border-0 bg-transparent p-0"
        >
          <SessionOverviewCard />
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={tNat("native:toolbar.workbenchAria")}
        title={t("nav.workbench")}
        onClick={() => void dispatch({ kind: "ui.toggleWorkbench" })}
        className={cn(
          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-xs font-medium transition-colors",
          menuToggleClass(workbenchOpen)
        )}
      >
        <PanelRight className="size-4" />
      </button>
    </div>
  );
}
