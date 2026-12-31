import { GitBranch, Globe, ShieldCheck } from "lucide-react";
import type { AuthoritativeApprovalRecord as Request } from "@solir/stave";
import { useI18n } from "../../i18n";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";

export function PortalApprovalCard({
  approval: item,
  total = 1,
  agent,
  branch,
}: {
  readonly approval: Request;
  readonly total?: number;
  readonly agent?: string;
  readonly branch?: string;
}) {
  const { t } = useI18n();
  return (
    <section
      aria-label={t("portal.approvalEyebrow")}
      className="rounded-2xl border border-amber-500/35 bg-card text-xs shadow-xs"
    >
      <div className="space-y-3 rounded-2xl bg-amber-500/[0.055] px-4 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          {item.sessionId && <ShieldCheck className="size-4 shrink-0 text-[var(--warn)]" />}
          {!item.sessionId && <Globe className="size-4 shrink-0 text-muted-foreground" />}
          <span className="truncate text-[13px] font-medium">{t("portal.approvalEyebrow")}</span>
          {!item.sessionId && (
            <span className="text-muted-foreground">{t("decision.unbound")}</span>
          )}
          {total > 1 && (
            <span className="text-muted-foreground">{t("decision.pending", { count: total })}</span>
          )}
          {agent && (
            <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
              <CliBrandIcon cliId={agent} className="size-3.5" />
              {resolveCliDisplayName(agent)}
            </span>
          )}
        </div>
        <div
          className="min-w-0 rounded-xl bg-background/80 px-3 py-2"
          key={item.id}
          data-solir-approval={item.id}
          data-testid="solir-portal-approval-card"
          data-layout="thread"
        >
          <div className="break-all font-mono">{item.action}</div>
          <div className="break-all text-muted-foreground">{item.impactScope}</div>
        </div>
        {branch && item.sessionId && (
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <GitBranch className="size-3.5 shrink-0" />
            <span className="truncate">{branch}</span>
          </div>
        )}
      </div>
    </section>
  );
}
