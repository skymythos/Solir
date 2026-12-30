import { useTranslation } from "react-i18next";
import { useState } from "react";
import { SidebarEnvFilterBar } from "./SidebarEnvFilterBar";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import {
  CalendarClock,
  SquarePen,
  PanelLeft,
  Puzzle,
  Ellipsis,
  Plus,
  SlidersHorizontal,
  Bot,
} from "lucide-react";
import type { PrimaryTab } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

const DESTINATIONS = [
  { tab: "automation", icon: CalendarClock, label: "nav.automation" },
  { tab: "employees", icon: Bot, label: "ade.destAgents" },
  { tab: "market", icon: Puzzle, label: "nav.marketplace" },
  { tab: "settings", icon: SlidersHorizontal, label: "sidebar.settings" },
] as const satisfies ReadonlyArray<{
  tab: PrimaryTab;
  icon: typeof CalendarClock;
  label: MessageKey;
}>;

const ITEMS_BY_PLACEMENT = {
  main: DESTINATIONS.filter(({ tab }) => tab !== "settings"),
  footer: DESTINATIONS.filter(({ tab }) => tab === "settings"),
};

export function SidebarNavigation({ placement }: { placement: keyof typeof ITEMS_BY_PLACEMENT }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const active = useSlice((s) => s.activeTab);
  return (
    <nav className="w-full">
      {ITEMS_BY_PLACEMENT[placement].map(({ tab, icon: Icon, label }) => (
        <button
          key={tab}
          type="button"
          data-testid={`solir-dest-${tab}`}
          aria-current={(active === tab && "page") || undefined}
          onClick={() => void dispatch({ kind: "nav.setTab", tab })}
          className={cn(
            "flex h-[31px] w-full cursor-pointer items-center gap-2 rounded-[9px] px-2 text-left text-[13.5px] transition-colors",
            active === tab && "bg-foreground/[0.08] font-medium text-foreground",
            active !== tab && "text-foreground/75 hover:bg-foreground/[0.05]"
          )}
        >
          <Icon className="size-4 shrink-0" strokeWidth={1.7} />
          <span className="min-w-0 flex-1 truncate">{t(label)}</span>
        </button>
      ))}
    </nav>
  );
}

export const ACTION =
  "flex h-[31px] min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[13.5px] text-foreground/95 transition-colors hover:bg-foreground/[0.055] focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none";
export const ICON =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-foreground/75 transition-colors hover:bg-foreground/[0.06] hover:text-foreground";

function SidebarMenu() {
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

export function SidebarTitleBar({ mobile }: { mobile: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  let dragRegion: "deep" | undefined;
  if (!mobile) dragRegion = "deep";
  return (
    <div
      data-tauri-drag-region={dragRegion}
      className="solir-macos-sidebar-drag-strip solir-macos-drag-strip relative flex h-11 select-none items-center justify-end px-1"
    >
      {!mobile && (
        <h2 className="pointer-events-none absolute inset-x-0 text-center text-[14px] font-semibold tracking-tight select-none">
          Solir
        </h2>
      )}
      <SidebarMenu />
      {!mobile && (
        <button
          type="button"
          aria-label={t("nav.collapseSidebar")}
          title={t("nav.collapseSidebar")}
          onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
          className={ICON}
        >
          <PanelLeft className="size-[17px]" />
        </button>
      )}
    </div>
  );
}

export function NewConversation({ onCreate }: { onCreate: () => void }) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const dispatch = useDispatch();
  return (
    <button
      type="button"
      className={ACTION + " w-full font-medium"}
      title={tNat("native:sidebar.newQuickChatAria")}
      onClick={() => {
        onCreate();
        void dispatch({ kind: "session.create", title: t("sidebar.newChat") });
      }}
    >
      <SquarePen className="size-4 shrink-0" strokeWidth={1.7} />
      {t("sidebar.newChat")}
    </button>
  );
}
