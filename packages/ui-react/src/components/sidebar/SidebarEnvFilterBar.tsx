import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from "../ui/dropdown-menu";
import type { SidebarEnvFilter } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

const FILTER_OPTIONS: ReadonlyArray<{ readonly id: SidebarEnvFilter; readonly key: MessageKey }> = [
  { id: "all", key: "connector.filterAll" },
  { id: "local", key: "connector.filterLocal" },
  { id: "remote", key: "connector.filterRemote" },
];

function chipClass(active: boolean): string {
  if (active) {
    return "bg-background text-foreground shadow-xs font-medium";
  }
  return "text-muted-foreground hover:text-foreground";
}

export function SidebarEnvFilterBar() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const filter = useSlice((s) => s.sidebarEnvFilter);
  const profilesCount = useSlice((s) => s.connector.profiles.length);

  if (profilesCount === 0 && filter === "all") return null;

  return (
    <div className="px-2.5 pb-1.5">
      <div className="grid grid-cols-3 rounded-lg bg-foreground/[0.05] p-0.5 text-[11px]">
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => void dispatch({ kind: "connector.setSidebarFilter", filter: opt.id })}
            className={cn(
              "cursor-pointer rounded-md px-1.5 py-1 text-center transition-colors",
              chipClass(filter === opt.id)
            )}
          >
            {t(opt.key)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SidebarEnvironmentMenu() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const filter = useSlice((s) => s.sidebarEnvFilter);
  const key = FILTER_OPTIONS.find((option) => option.id === filter)?.key;
  let label = t("sidebar.allEnvironments");
  if (filter !== "all" && key) label = t(key);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="ml-auto mr-1 inline-flex h-6 min-w-0 cursor-pointer items-center gap-0.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-foreground/[0.06]"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {FILTER_OPTIONS.map((opt) => (
          <DropdownMenuItem
            key={opt.id}
            onSelect={() => void dispatch({ kind: "connector.setSidebarFilter", filter: opt.id })}
          >
            {t(opt.key)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
