import { approvalStatus } from "@solir/protocol";
import { useTranslation } from "react-i18next";
import { CheckCircle2, GitBranch, ShieldCheck } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { useSessionOverview } from "../useSessionOverview";
import { RichDiffView } from "./RichDiffView";
import { WorkbenchFileViewer } from "./WorkbenchFileViewer";

const signatureLength = 14;

const STATUS_VARIANTS: Record<string, BadgeProps["variant"]> = {
  approved: "ok",
  rejected: "destructive",
  pending: "warn",
};

function resolveApprovalBadgeVariant(status: string): BadgeProps["variant"] {
  return STATUS_VARIANTS[status] ?? "warn";
}

function resolveApprovalBadgeLabel(
  status: string,
  t: (k: "approval.approved" | "approval.rejected" | "sidebar.pendingCount") => string
): string {
  if (status === approvalStatus.approved) return t("approval.approved");
  if (status === approvalStatus.rejected) return t("approval.rejected");
  return t("sidebar.pendingCount");
}

function formatApprovalStamp(signature: string | undefined, status: string): string {
  if (signature) return signature.slice(0, signatureLength);
  return status;
}

export function WorkbenchDiffTab({ focusPath }: { focusPath?: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="min-h-0 flex-1">
        <RichDiffView focusPath={focusPath} />
      </div>
    </div>
  );
}

export function WorkbenchFilesTab() {
  return <WorkbenchFileViewer />;
}

export function WorkbenchApprovalsTab() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const approvalsById = useSlice((s) => s.approvalsById);
  const approvals = Object.values(approvalsById);

  return (
    <ScrollArea className="h-full pr-1">
      <div className="space-y-2.5 pb-4">
        {approvals.map((ap) => (
          <div key={ap.id} className="space-y-2 rounded-xl border border-border bg-card p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-foreground">{ap.title}</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                  {ap.action}
                </div>
              </div>
              <Badge variant={resolveApprovalBadgeVariant(ap.status)}>
                {resolveApprovalBadgeLabel(ap.status, t)}
              </Badge>
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              {t("approval.impact")}: {ap.impactScope} · {t("approval.channel")}: {ap.channel}
            </p>
            {ap.status === "pending" && (
              <Button
                size="sm"
                className="w-full"
                onClick={() => void dispatch({ kind: "approval.openModal", approvalId: ap.id })}
              >
                {tNat("native:approval.reviewButton")}
              </Button>
            )}
            {ap.status !== "pending" && (
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--ok)]">
                <CheckCircle2 className="size-3.5" />
                <span className="font-mono">
                  {formatApprovalStamp(ap.serverSignature, ap.status)}
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    </ScrollArea>
  );
}

export function WorkbenchMcpTab() {
  const { t } = useI18n();
  const { mcpUsage } = useSessionOverview();
  return (
    <ScrollArea className="h-full pr-1">
      <h3 className="mb-2 text-xs font-medium">{t("sessionOverview.mcpUsage")}</h3>
      {mcpUsage.length === 0 && (
        <p className="text-xs text-muted-foreground">{t("sessionOverview.noMcp")}</p>
      )}
      {mcpUsage.map((item) => (
        <section
          key={item.server}
          className="mb-2 space-y-2 rounded-xl border border-border p-3 text-xs"
        >
          <div className="flex items-center gap-2">
            <strong className="min-w-0 flex-1 truncate">{item.server}</strong>
            {item.mounted && <Badge variant="outline">{t("sessionOverview.mounted")}</Badge>}
            <span data-error={item.hasError} className="data-[error=true]:text-destructive">
              {item.callCount} {t("sessionOverview.calls")}
            </span>
          </div>
          {item.tools.map((tool) => (
            <code key={tool} className="block break-all">
              {tool}
            </code>
          ))}
        </section>
      ))}
    </ScrollArea>
  );
}

export function WorkbenchThreadsTab() {
  const { t } = useI18n();
  const { threads } = useSessionOverview();

  if (threads.length === 0) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border bg-card/60 p-4 text-center text-xs text-muted-foreground">
        {t("sessionOverview.noThreads")}
      </div>
    );
  }

  return (
    <ScrollArea className="h-full pr-1">
      <div className="space-y-2 pb-4">
        {threads.map((th) => (
          <div key={th.id} className="space-y-1.5 rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
                <GitBranch className="size-3.5 shrink-0 text-primary" />
                <span className="truncate">{th.title}</span>
              </span>
              <Badge variant="outline">{th.status}</Badge>
            </div>
            <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
              <span className="truncate">{th.branch}</span>
              <span>
                <span className="text-[var(--ok)]">+{th.added}</span>{" "}
                <span className="text-destructive">-{th.deleted}</span>
              </span>
            </div>
          </div>
        ))}
      </div>
    </ScrollArea>
  );
}

export function WorkbenchP2PTab() {
  const p2p = useSlice((s) => s.p2p);
  const { t } = useI18n();
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-3.5 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-sans text-sm font-semibold">{t("workbench.p2pTitle")}</span>
        <Badge variant="ok">{t("workbench.p2pVerified")}</Badge>
      </div>
      <div className="space-y-1.5 text-muted-foreground">
        <div className="flex justify-between gap-2">
          <span>{t("workbench.discovery")}</span>
          <span className="font-mono text-foreground">{p2p.mode}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>{t("workbench.e2e")}</span>
          <span className="font-mono text-foreground">{p2p.pqcHandshake}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>{t("workbench.offlineUpdater")}</span>
          <span className="font-mono text-foreground">{p2p.pqcUpdater}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>{t("p2p.centralizedCloud")}</span>
          <span className="font-mono text-[var(--ok)]">{t("workbench.zeroDep")}</span>
        </div>
      </div>
      <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/60 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[var(--ok)]" />
        <span>{t("workbench.p2pNote")}</span>
      </div>
    </div>
  );
}
