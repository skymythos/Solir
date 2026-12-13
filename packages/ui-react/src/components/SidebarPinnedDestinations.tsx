import type { ComponentType } from "react";
import { Activity, CircleCheck, Cpu, Home, Puzzle, Settings, Sparkles, Users } from "lucide-react";
import type { PinnedDestinationId } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const DESTINATION_META: Readonly<
  Record<
    PinnedDestinationId,
    {
      readonly icon: ComponentType<{ className?: string; strokeWidth?: number }>;
      readonly labelKey: MessageKey;
    }
  >
> = {
  home: { icon: Home, labelKey: "ade.destHome" },
  review: { icon: CircleCheck, labelKey: "ade.destReview" },
  automation: { icon: Activity, labelKey: "nav.automation" },
  agents: { icon: Users, labelKey: "ade.destAgents" },
  market: { icon: Puzzle, labelKey: "nav.marketplace" },
  skills: { icon: Sparkles, labelKey: "ade.destSkills" },
  mcp: { icon: Cpu, labelKey: "ade.destMcp" },
  settings: { icon: Settings, labelKey: "ade.destSettings" },
};

function destButtonClass(dest: PinnedDestinationId, isActive: boolean): string {
  if (!isActive) {
    return "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground";
  }
  if (dest === "home") {
    return "font-medium text-foreground hover:bg-foreground/[0.05]";
  }
  return "bg-foreground/[0.08] font-medium text-foreground";
}

function ariaCurrentFor(isActive: boolean): "page" | undefined {
  if (isActive) return "page";
  return undefined;
}

export function SidebarPinnedDestinations() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const pinnedDestinations = useSlice((s) => s.pinnedDestinations);
  const activeDestination = useSlice((s) => s.activeDestination);
  const diffCount = useSlice((s) => s.diffs.length);
  const annotationCount = useSlice((s) => s.browserAnnotations.length);
  const pendingApprovalCount = useSlice(
    (s) => Object.values(s.approvalsById).filter((a) => a.status === "pending").length
  );
  const reviewCount = diffCount + pendingApprovalCount + annotationCount;
  const visibleDestinations = pinnedDestinations.filter(
    (dest) => dest !== "settings" && dest !== "home"
  );

  return (
    <nav
      aria-label={t("ade.pinnedSection")}
      data-testid="solir-pinned-destinations"
      className="space-y-0.5"
    >
      {visibleDestinations.map((dest) => {
        const meta = DESTINATION_META[dest];
        const Icon = meta.icon;
        const isActive = activeDestination === dest;
        const showReviewBadge = dest === "review" && reviewCount > 0;
        return (
          <button
            key={dest}
            type="button"
            data-testid={`solir-dest-${dest}`}
            aria-current={ariaCurrentFor(isActive)}
            onClick={() => void dispatch({ kind: "ade.selectDestination", destination: dest })}
            className={cn(
              "flex h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[13px] transition-colors",
              destButtonClass(dest, isActive)
            )}
          >
            <Icon className="size-[15px] shrink-0 opacity-80" strokeWidth={1.7} />
            <span className="min-w-0 flex-1 truncate">{t(meta.labelKey)}</span>
            {showReviewBadge && (
              <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-foreground/[0.09] px-1.5 font-mono text-[10px] font-medium text-foreground/80">
                {reviewCount}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
