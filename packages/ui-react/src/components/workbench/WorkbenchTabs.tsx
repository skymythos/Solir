import { useTranslation } from "react-i18next";
import { CheckCircle2, FileCode2, Folder, GitBranch, ShieldCheck } from "lucide-react";
import type { SessionThreadSummary, WorkspaceFileNode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { RichDiffView } from "./RichDiffView";

const EMPTY_THREADS: readonly SessionThreadSummary[] = Object.freeze([]);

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
  if (status === "approved") return t("approval.approved");
  if (status === "rejected") return t("approval.rejected");
  return t("sidebar.pendingCount");
}

function formatFileSize(file: WorkspaceFileNode): string {
  if (file.kind === "file") {
    return `${(file.size / 1024).toFixed(1)} KB`;
  }
  return "dir";
}

function formatApprovalStamp(signature: string | undefined, status: string): string {
  if (signature) return signature.slice(0, 14);
  return status;
}

export function WorkbenchDiffTab({ focusPath }: { focusPath?: string }) {
  return <RichDiffView focusPath={focusPath} />;
}

export function WorkbenchFilesTab() {
  const files = useSlice((s) => s.files);
  return (
    <ScrollArea className="h-full pr-1">
      <div className="space-y-1 pb-4">
        {files.map((f) => (
          <div
            key={f.path}
            className="flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 text-xs hover:border-border hover:bg-secondary/60"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              {f.kind === "directory" && <Folder className="size-3.5 shrink-0 text-primary" />}
              {f.kind !== "directory" && (
                <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate font-mono text-foreground">{f.path}</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
              {formatFileSize(f)}
            </span>
          </div>
        ))}
      </div>
    </ScrollArea>
  );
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

export function WorkbenchThreadsTab() {
  const { t } = useI18n();
  const threads = useSlice((s) => s.threadsBySession[s.activeSessionId] ?? EMPTY_THREADS);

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
