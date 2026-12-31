import { createContext, useContext, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { elapsedLabel, useCurrentMinute } from "../ui/relativeTime";

const Clock = createContext(0);

export function SidebarClock({ children }: { children: ReactNode }) {
  const minute = useCurrentMinute();
  return <Clock.Provider value={minute}>{children}</Clock.Provider>;
}

export function ThreadTime({ updatedAt }: { updatedAt: string }) {
  const { t } = useI18n();
  const now = useContext(Clock);
  const minutes = now - Math.floor(Date.parse(updatedAt) / 60_000);
  if (!now || !Number.isFinite(minutes)) return null;
  return (
    <time
      aria-hidden
      dateTime={updatedAt}
      className="text-right text-[11px] font-normal tabular-nums text-muted-foreground group-has-[[data-state=open]]:invisible group-hover:invisible group-focus-within:invisible [@media(hover:none)]:invisible"
    >
      {elapsedLabel(minutes, t)}
    </time>
  );
}
