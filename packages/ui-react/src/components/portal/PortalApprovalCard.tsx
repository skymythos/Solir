import type { FormEvent } from "react";
import type { AuthoritativeApprovalRecord } from "@solir/stave";
import { Check, ShieldAlert, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

function resolveRiskBadgeVariant(level: AuthoritativeApprovalRecord["riskLevel"]) {
  if (level === "critical") return "destructive" as const;
  return "warn" as const;
}

export function PortalApprovalCard({
  approval,
}: {
  readonly approval: AuthoritativeApprovalRecord;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busy = Boolean(approval.submitting);

  const handleDecision = (decision: "approved" | "rejected") => {
    if (busy) return;
    void dispatch({
      kind: "approval.resolve",
      approvalId: approval.id,
      decision,
      actor: "local-owner",
      idempotencyKey: `portal-${decision}-${approval.id}-${Date.now()}`,
    });
  };

  const attachKeyShortcuts = (el: HTMLElement | null) => {
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleDecision("rejected");
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && el.contains(document.activeElement)) {
        e.preventDefault();
        handleDecision("approved");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    handleDecision("approved");
  };

  return (
    <section
      ref={attachKeyShortcuts}
      aria-label={t("portal.approvalEyebrow")}
      data-testid="solir-portal-approval-card"
      className="w-full rounded-2xl border border-primary/35 bg-card/95 p-3.5 shadow-sm"
    >
      <form onSubmit={handleSubmit} className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="size-4 shrink-0 text-primary" />
            <span className="text-xs font-semibold text-foreground">
              {t("portal.approvalEyebrow")}
            </span>
          </div>
          <Badge variant={resolveRiskBadgeVariant(approval.riskLevel)}>{approval.riskLevel}</Badge>
        </div>

        <div className="rounded-xl border border-border/80 bg-secondary/55 px-3 py-2 font-mono text-[12px] leading-snug break-all text-foreground">
          {approval.action}
        </div>

        {approval.impactScope && (
          <p className="text-[11.5px] leading-snug text-muted-foreground">{approval.impactScope}</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] text-muted-foreground">
            {t("portal.approvalShortcutHint")}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => handleDecision("rejected")}
              className="h-7 gap-1 px-2.5 text-xs"
            >
              <X className="size-3.5" />
              <span>{t("portal.approvalDecline")}</span>
            </Button>
            <Button type="submit" size="sm" disabled={busy} className="h-7 gap-1 px-3 text-xs">
              <Check className="size-3.5" />
              <span>{t("portal.approvalApprove")}</span>
            </Button>
          </div>
        </div>
      </form>
    </section>
  );
}
