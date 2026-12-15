import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  GitPullRequest,
  Loader2,
  Plus,
  RefreshCw,
  XCircle,
} from "lucide-react";
import type { GitHubCheckRunSummary, GitHubPrStatusSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { PrCreateForm } from "./PrCreateForm";

const PR_STATE_VARIANTS: Readonly<Record<string, BadgeProps["variant"]>> = {
  OPEN: "ok",
  MERGED: "default",
  CLOSED: "destructive",
};

const REVIEW_VARIANTS: Readonly<Record<string, BadgeProps["variant"]>> = {
  APPROVED: "ok",
  CHANGES_REQUESTED: "destructive",
  REVIEW_REQUIRED: "warn",
};

function optionalSessionId(id: string): string | undefined {
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function resolveCheckVariant(check: GitHubCheckRunSummary): BadgeProps["variant"] {
  const conclusion = check.conclusion.toUpperCase();
  if (conclusion === "SUCCESS" || conclusion === "SKIPPED" || conclusion === "NEUTRAL") return "ok";
  if (conclusion === "FAILURE" || conclusion === "TIMED_OUT" || conclusion === "CANCELLED") {
    return "destructive";
  }
  return "warn";
}

function CheckStatusIcon({ check }: { readonly check: GitHubCheckRunSummary }) {
  const variant = resolveCheckVariant(check);
  if (variant === "ok") return <CheckCircle2 className="size-2.5 shrink-0" />;
  if (variant === "destructive") return <XCircle className="size-2.5 shrink-0" />;
  return <Clock className="size-2.5 shrink-0" />;
}

function PrActiveSummary({ pr }: { readonly pr: GitHubPrStatusSummary }) {
  const { t } = useI18n();
  const stateVariant = PR_STATE_VARIANTS[pr.state.toUpperCase()] ?? "secondary";
  const reviewVariant = REVIEW_VARIANTS[pr.reviewDecision.toUpperCase()] ?? "outline";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-mono text-[11px] font-semibold text-primary">
            #{pr.number}
          </span>
          <span className="truncate text-xs font-medium text-foreground">{pr.title}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pr.isDraft && <Badge variant="outline">{t("pr.draftBadge")}</Badge>}
          {pr.state && <Badge variant={stateVariant}>{pr.state}</Badge>}
          {pr.reviewDecision && <Badge variant={reviewVariant}>{pr.reviewDecision}</Badge>}
          {pr.url && (
            <a
              href={pr.url}
              target="_blank"
              rel="noreferrer"
              aria-label={t("pr.openLinkAria")}
              title={t("pr.openLinkAria")}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      </div>

      {pr.checks.length > 0 && (
        <div data-testid="solir-pr-checks" className="flex flex-wrap gap-1">
          {pr.checks.map((check) => (
            <Badge
              key={check.name}
              variant={resolveCheckVariant(check)}
              data-testid={`solir-pr-check-${check.name}`}
              className="gap-1 px-1.5 py-0 text-[10px]"
            >
              <CheckStatusIcon check={check} />
              <span className="max-w-[140px] truncate">{check.name}</span>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

function PrCardBody({
  pr,
  projectId,
  sessionId,
  loading,
  creating,
  onCloseCreate,
}: {
  readonly pr: GitHubPrStatusSummary | null;
  readonly projectId: string;
  readonly sessionId?: string;
  readonly loading: boolean;
  readonly creating: boolean;
  readonly onCloseCreate: () => void;
}) {
  const { t } = useI18n();
  if (!pr) return <div className="text-[11px] text-muted-foreground">{t("pr.notLoadedHint")}</div>;
  if (!pr.ghAvailable) {
    return (
      <div className="text-[11px] text-muted-foreground">{pr.detail || t("pr.ghUnavailable")}</div>
    );
  }
  if (pr.hasPr) return <PrActiveSummary pr={pr} />;
  if (creating) {
    return (
      <PrCreateForm
        projectId={projectId}
        sessionId={sessionId}
        loading={loading}
        onClose={onCloseCreate}
      />
    );
  }
  return <div className="text-[11px] text-muted-foreground">{t("pr.noPrYet")}</div>;
}

export function PullRequestStatusCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const pr = useSlice((s) => s.githubPrStatus);
  const loading = useSlice((s) => s.githubPrLoading);
  const [creating, setCreating] = useState(false);

  if (!activeProjectId) return null;

  const sessionId = optionalSessionId(activeSessionId);
  const showCreateBtn = Boolean(pr && pr.ghAvailable && !pr.hasPr && !creating);

  return (
    <div
      data-testid="solir-pr-status-card"
      className="shrink-0 space-y-1.5 rounded-xl border border-border bg-card p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <GitPullRequest className="size-3.5 text-primary" />
          <span>{t("pr.cardTitle")}</span>
        </div>
        <div className="flex items-center gap-1">
          {showCreateBtn && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="solir-pr-create-toggle"
              onClick={() => setCreating(true)}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <Plus className="size-3" />
              <span>{t("pr.createAction")}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={loading}
            data-testid="solir-pr-refresh-btn"
            aria-label={t("pr.refreshAria")}
            title={t("pr.refreshAria")}
            onClick={() =>
              void dispatch({ kind: "githubPr.status", projectId: activeProjectId, sessionId })
            }
            className="size-6"
          >
            {loading && <Loader2 className="size-3 animate-spin" />}
            {!loading && <RefreshCw className="size-3" />}
          </Button>
        </div>
      </div>

      <PrCardBody
        pr={pr}
        projectId={activeProjectId}
        sessionId={sessionId}
        loading={loading}
        creating={creating}
        onCloseCreate={() => setCreating(false)}
      />
    </div>
  );
}
