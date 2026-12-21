import { useState } from "react";
import { SidebarEnvFilterBar } from "./SidebarEnvFilterBar";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  CalendarClock,
  Puzzle,
  Ellipsis,
  Plus,
  FileSearch,
  Home,
  SlidersHorizontal,
  Bot,
} from "lucide-react";
import type { PrimaryTab } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const DESTINATIONS = [
  { tab: "chat", icon: Home, label: "ade.destHome" },
  { tab: "review", icon: FileSearch, label: "ade.destReview" },
  { tab: "automation", icon: CalendarClock, label: "nav.automation" },
  { tab: "employees", icon: Bot, label: "ade.destAgents" },
  { tab: "market", icon: Puzzle, label: "nav.marketplace" },
  { tab: "settings", icon: SlidersHorizontal, label: "ade.destSettings" },
] as const satisfies ReadonlyArray<{
  tab: PrimaryTab | "review";
  icon: typeof Home;
  label: MessageKey;
}>;

const ITEMS_BY_PLACEMENT = {
  main: DESTINATIONS.filter(({ tab }) => tab !== "chat" && tab !== "settings"),
  footer: DESTINATIONS.filter(({ tab }) => tab === "settings"),
  rail: DESTINATIONS,
};

export function SidebarNavigation({
  placement,
  onNavigate,
}: {
  placement: keyof typeof ITEMS_BY_PLACEMENT;
  onNavigate?: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const rail = placement === "rail";
  const count = useSlice((s) => {
    if (placement !== "main") return 0;
    return s.diffs.length + s.browserAnnotations.length;
  });
  const active = useSlice((s) => {
    if (s.reviewRailOpen) return "review";
    return s.activeTab;
  });
  function accessibleName(tab: string, label: MessageKey) {
    if (rail) return t(label);
    if (tab === "review") return t("sidebar.reviewChanges");
    if (tab === "settings") return t("sidebar.settings");
    return t(label);
  }
  const badge = count > 0 && (
    <span className="order-last min-w-4 rounded-full bg-foreground px-1 text-center text-[11px] text-background">
      {count}
    </span>
  );
  const items = ITEMS_BY_PLACEMENT[placement];
  return (
    <nav
      data-testid={(rail && "solir-review-icon-rail") || undefined}
      className={cn(
        rail &&
          "flex w-11 shrink-0 flex-col items-center gap-1.5 border-r border-border/80 bg-secondary/40 py-2.5",
        !rail && "w-full"
      )}
    >
      {items.map(({ tab, icon: Icon, label }) => (
        <button
          key={tab}
          type="button"
          data-testid={`solir-dest-${tab}`}
          aria-label={accessibleName(tab, label)}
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
            destinationClass(rail, active === tab),
            rail && tab === "settings" && "mt-auto"
          )}
        >
          <Icon className="size-4 shrink-0" strokeWidth={1.7} />
          {tab === "review" && badge}
          {!rail && <span className="min-w-0 flex-1 truncate">{t(label)}</span>}
        </button>
      ))}
    </nav>
  );
}

export const ACTION =
  "flex h-[31px] min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[13.5px] text-foreground/95 transition-colors hover:bg-foreground/[0.055] focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none";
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

function destinationClass(rail: boolean, selected: boolean) {
  return cn(
    "cursor-pointer transition-colors",
    rail && "inline-flex size-8 items-center justify-center rounded-lg",
    !rail && "flex h-[31px] w-full items-center gap-2 rounded-[9px] px-2 text-left text-[13.5px]",
    selected && "bg-foreground/[0.08] font-medium text-foreground",
    !selected && "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground"
  );
}
