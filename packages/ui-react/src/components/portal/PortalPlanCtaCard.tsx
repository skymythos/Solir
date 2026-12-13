import { Play, Sparkles } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

export function PortalPlanCtaCard({ blockId }: { readonly blockId: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const selectedCli = useSlice((s) => s.selectedCli);
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedEffort = useSlice((s) => s.selectedEffort);

  const handleImplement = () => {
    void dispatch({ kind: "composer.setCollaborationMode", mode: "default" });
    void dispatch({ kind: "portal.dismissPlanCta", blockId });
    void dispatch({
      kind: "chat.send",
      sessionId: activeSessionId,
      cli: selectedCli,
      model: selectedModel,
      effort: selectedEffort,
      prompt: "Implement the plan above.",
      idempotencyKey: `plan-impl-${blockId}-${Date.now()}`,
    });
  };

  const handleDismiss = () => {
    void dispatch({ kind: "portal.dismissPlanCta", blockId });
  };

  return (
    <section
      aria-label={t("portal.planCtaTitle")}
      data-testid="solir-portal-plan-cta-card"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/30 bg-card/95 px-3.5 py-2.5 shadow-sm"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Sparkles className="size-4 shrink-0 text-primary" />
        <div className="min-w-0">
          <div className="text-xs font-semibold text-foreground">{t("portal.planCtaTitle")}</div>
          <p className="truncate text-[11.5px] text-muted-foreground">{t("portal.planCtaDesc")}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={handleDismiss}
          className="h-7 px-2.5 text-xs text-muted-foreground"
        >
          {t("portal.planCtaDismiss")}
        </Button>
        <Button size="sm" onClick={handleImplement} className="h-7 gap-1.5 px-3 text-xs">
          <Play className="size-3" />
          <span>{t("portal.planCtaImplement")}</span>
        </Button>
      </div>
    </section>
  );
}
