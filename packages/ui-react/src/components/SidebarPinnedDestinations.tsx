import type { ComponentType } from "react";
import { Bot, Cpu, FileDiff, Home, Package, Settings, Sparkles, Workflow } from "lucide-react";
import type { PinnedDestinationId } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const DESTINATION_META: Readonly<
  Record<
    PinnedDestinationId,
    { readonly icon: ComponentType<{ className?: string }>; readonly labelKey: MessageKey }
  >
> = {
  home: { icon: Home, labelKey: "ade.destHome" },
  review: { icon: FileDiff, labelKey: "ade.destReview" },
  automation: { icon: Workflow, labelKey: "nav.automation" },
  agents: { icon: Bot, labelKey: "ade.destAgents" },
  market: { icon: Package, labelKey: "nav.marketplace" },
  skills: { icon: Sparkles, labelKey: "ade.destSkills" },
  mcp: { icon: Cpu, labelKey: "ade.destMcp" },
  settings: { icon: Settings, labelKey: "ade.destSettings" },
};

function destButtonClass(isActive: boolean): string {
  if (isActive) {
    return "bg-foreground/[0.07] text-foreground font-medium";
  }
  return "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground";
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
  const visibleDestinations = pinnedDestinations.filter((dest) => dest !== "settings");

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
              "flex h-7 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs transition-colors",
              destButtonClass(isActive)
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t(meta.labelKey)}</span>
            {showReviewBadge && (
              <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-[var(--warn)]/20 px-1.5 font-mono text-[9.5px] font-semibold text-[var(--warn)]">
                {reviewCount}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
