import { Globe, ShieldAlert } from "lucide-react";
import type { AuthoritativeApprovalRecord as Request } from "@solir/stave";
import { useI18n } from "../../i18n";
export function PortalApprovalCard({
  approval: item,
  total = 1,
}: {
  readonly approval: Request;
  readonly total?: number;
}) {
  const { t } = useI18n();
  return (
    <section
      aria-label={t("portal.approvalEyebrow")}
      className="mt-3.5 rounded-xl border border-border/80 bg-card/65 px-3.5 py-3 text-xs"
    >
      {(!item.sessionId || total > 1) && (
        <div className="mb-2 flex items-center gap-2 text-muted-foreground">
          {!item.sessionId && <span>{t("decision.unbound")}</span>}
          {total > 1 && <span className="ml-auto">{t("decision.pending", { count: total })}</span>}
        </div>
      )}
      <div className="flex items-center gap-2.5">
        {item.sessionId && <ShieldAlert className="size-4 shrink-0 text-[var(--warn)]" />}
        {!item.sessionId && <Globe className="size-4 shrink-0 text-muted-foreground" />}
        <div
          className="min-w-0 flex-1"
          key={item.id}
          data-solir-approval={item.id}
          data-testid="solir-portal-approval-card"
          data-layout="thread"
        >
          <div className="break-all font-mono">{item.action}</div>
          <div className="break-all text-muted-foreground">{item.impactScope}</div>
        </div>
      </div>
    </section>
  );
}
