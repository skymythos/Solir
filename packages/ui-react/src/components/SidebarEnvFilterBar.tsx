import type { SidebarEnvFilter } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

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
