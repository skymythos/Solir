import type { AuthoritativeApprovalRecord } from "@solir/stave";
import { ShieldAlert } from "lucide-react";
import { useI18n } from "../../i18n";

export function PortalApprovalCard({
  approval,
}: {
  readonly approval: AuthoritativeApprovalRecord;
}) {
  const { t } = useI18n();
  return (
    <section
      aria-label={t("portal.approvalEyebrow")}
      data-testid="solir-portal-approval-card"
      className="flex w-full items-start gap-2 rounded-xl border border-border/70 bg-card px-3 py-2.5 text-xs"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1" key={approval.id} data-solir-approval={approval.id}>
        <div className="break-all font-medium">{approval.action}</div>
        <div className="break-all text-muted-foreground">{approval.impactScope}</div>
      </div>
    </section>
  );
}
