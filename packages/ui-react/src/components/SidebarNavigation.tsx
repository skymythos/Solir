import { useState } from "react";
import { SidebarEnvFilterBar } from "./SidebarEnvFilterBar";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Activity, Box, Ellipsis, Plus, CircleCheck, Home, Settings, Users } from "lucide-react";
import type { PrimaryTab } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const DESTINATIONS = [
  { tab: "chat", icon: Home, label: "ade.destHome" },
  { tab: "review", icon: CircleCheck, label: "ade.destReview" },
  { tab: "automation", icon: Activity, label: "nav.automation" },
  { tab: "employees", icon: Users, label: "ade.destAgents" },
  { tab: "market", icon: Box, label: "nav.marketplace" },
  { tab: "settings", icon: Settings, label: "ade.destSettings" },
] as const satisfies ReadonlyArray<{
  tab: PrimaryTab | "review";
  icon: typeof Home;
  label: MessageKey;
}>;

const MORE_ITEMS = DESTINATIONS.filter(({ tab }) => tab !== "review" && tab !== "settings");

export function SidebarNavigation({
  rail = false,
  onNavigate,
}: {
  rail?: boolean;
  onNavigate?: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const active = useSlice((s) => {
    if (s.reviewRailOpen) return "review";
    return s.activeTab;
  });
  let items: ReadonlyArray<(typeof DESTINATIONS)[number]> = MORE_ITEMS;
  if (rail) items = DESTINATIONS;
  return (
    <nav
      data-testid={(rail && "solir-review-icon-rail") || undefined}
      className={cn(
        rail &&
          "flex w-11 shrink-0 flex-col items-center gap-1.5 border-r border-border/80 bg-secondary/40 py-2.5",
        !rail && "space-y-0.5"
      )}
    >
      {items.map(({ tab, icon: Icon, label }) => (
        <button
          key={tab}
          type="button"
          data-testid={`solir-dest-${tab}`}
          aria-label={t(label)}
          aria-current={(active === tab && "page") || undefined}
          title={(rail && t(label)) || undefined}
          onClick={() => {
            onNavigate?.();
            if (tab === "review") {
              void dispatch({ kind: "ui.setReviewRailOpen", open: true });
              return;
            }
            void dispatch({ kind: "nav.setTab", tab });
          }}
          className={cn(
            "cursor-pointer transition-colors",
            rail && "inline-flex size-8 items-center justify-center rounded-lg",
            !rail &&
              "flex h-[34px] w-full items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[13px]",
            active === tab && "bg-foreground/[0.08] font-medium text-foreground",
            active !== tab && "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground"
          )}
        >
          <Icon className="size-[15px] shrink-0 opacity-80" strokeWidth={1.7} />
          {!rail && <span className="min-w-0 flex-1 truncate">{t(label)}</span>}
        </button>
      ))}
    </nav>
  );
}

export const ACTION =
  "flex h-[34px] min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] text-foreground/95 transition-colors hover:bg-foreground/[0.055] focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none";
export const ICON =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-foreground/75 transition-colors hover:bg-foreground/[0.06] hover:text-foreground";

export function SidebarMenu() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t("sidebar.more")}
          aria-label={t("sidebar.more")}
          data-testid="solir-sidebar-more"
          className={ICON}
        >
          <Ellipsis className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-1.5">
        <SidebarNavigation onNavigate={() => setOpen(false)} />
        <SidebarEnvFilterBar />
        <button
          type="button"
          className={ACTION + " w-full"}
          onClick={() => {
            setOpen(false);
            void dispatch({ kind: "connector.setQuickPairModal", open: true });
          }}
        >
          <Plus className="size-4" />
          {t("connector.pairCluster")}
        </button>
      </PopoverContent>
    </Popover>
  );
}
