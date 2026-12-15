import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderGit2,
  History,
  MessageSquare,
} from "lucide-react";
import type {
  ExternalSessionCandidateSummary,
  SandboxState,
  SessionImportApplyResult,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const DEFAULT_SESSION_IMPORT_SOURCES: readonly string[] = ["claude", "codex", "antigravity"];

function toggleSelectedId(ids: readonly string[], targetId: string): readonly string[] {
  if (ids.includes(targetId)) {
    return ids.filter((id) => id !== targetId);
  }
  return [...ids, targetId];
}

function resolveSelectedSessionIds(
  selectedIds: readonly string[],
  candidates: readonly ExternalSessionCandidateSummary[]
): readonly string[] {
  const validIds = new Set(candidates.map((item) => item.id));
  const explicit = selectedIds.filter((id) => validIds.has(id));
  if (explicit.length > 0) return explicit;
  return candidates.filter((item) => !item.alreadyImported).map((item) => item.id);
}

function isSessionDiscoveryBlocked(
  scanned: boolean,
  discoveryGranted: boolean,
  sandbox: SandboxState | null
): boolean {
  if (scanned) return !discoveryGranted;
  if (sandbox) return !sandbox.discovery.allowPathScan;
  return false;
}

function SessionCandidateRow({
  candidate,
  checked,
  onToggle,
}: {
  readonly candidate: ExternalSessionCandidateSummary;
  readonly checked: boolean;
  readonly onToggle: (id: string) => void;
}) {
  const { t } = useI18n();
  const displayTitle = candidate.title || candidate.id;

  return (
    <label
      data-testid={`solir-session-import-candidate-${candidate.id}`}
      className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-foreground/[0.02]"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(candidate.id)}
        aria-label={displayTitle}
        className="mt-0.5 size-4 shrink-0 rounded border-border accent-primary"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate font-sans text-[13px] font-medium text-foreground">
              {displayTitle}
            </span>
            <Badge variant="outline" className="font-mono text-[10.5px]">
              {candidate.source}
            </Badge>
            <Badge variant="secondary" className="gap-1 text-[10.5px]">
              <MessageSquare className="size-2.5" />
              <span>{t("market.sessionImportMessages", { count: candidate.messageCount })}</span>
            </Badge>
          </div>
          {candidate.alreadyImported && (
            <Badge variant="ok" data-testid={`solir-session-imported-${candidate.id}`}>
              {t("market.sessionImportAlreadyDone")}
            </Badge>
          )}
        </div>

        {candidate.projectCwd && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <FolderGit2 className="size-3 shrink-0" />
            <span className="truncate font-mono">{candidate.projectCwd}</span>
          </div>
        )}

        {candidate.preview && (
          <p className="m-0 line-clamp-2 text-[11.5px] text-muted-foreground/85">
            {candidate.preview}
          </p>
        )}
      </div>
    </label>
  );
}

function SessionImportResultBanner({ result }: { readonly result: SessionImportApplyResult }) {
  const { t } = useI18n();

  return (
    <div
      data-testid="solir-session-import-apply-summary"
      className="space-y-1.5 rounded-2xl border border-border/75 bg-card/85 px-4 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
        <CheckCircle2 className="size-4 shrink-0 text-[var(--ok)]" />
        <span>{t("market.sessionImportAppliedSummary", { count: result.importedCount })}</span>
        {result.skippedCount > 0 && (
          <Badge variant="secondary">
            {t("market.sessionImportSkipped", { count: result.skippedCount })}
          </Badge>
        )}
      </div>
      {result.warnings.length > 0 && (
        <div className="space-y-1">
          {result.warnings.map((warning) => (
            <div key={warning} className="flex items-start gap-1.5 text-xs text-[var(--warn)]">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{warning}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SessionCandidatesChecklist({
  candidates,
  selectedIds,
  busy,
  canApply,
  onToggle,
  onApply,
}: {
  readonly candidates: readonly ExternalSessionCandidateSummary[];
  readonly selectedIds: readonly string[];
  readonly busy: boolean;
  readonly canApply: boolean;
  readonly onToggle: (id: string) => void;
  readonly onApply: () => void;
}) {
  const { t } = useI18n();
  if (candidates.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {candidates.map((cand) => (
          <SessionCandidateRow
            key={cand.id}
            candidate={cand}
            checked={selectedIds.includes(cand.id)}
            onToggle={onToggle}
          />
        ))}
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          data-testid="solir-session-import-apply-btn"
          disabled={busy || !canApply}
          onClick={onApply}
        >
          <Download className="size-3.5" />
          <span>{t("market.sessionImportApply")}</span>
        </Button>
      </div>
    </div>
  );
}

export function SessionHistoryImportSection() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const candidates = useSlice((s) => s.externalSessionCandidates);
  const discoveryGranted = useSlice((s) => s.externalSessionDiscoveryGranted);
  const scanned = useSlice((s) => s.externalSessionScanned);
  const busy = useSlice((s) => s.externalSessionImportBusy);
  const lastResult = useSlice((s) => s.lastSessionImportResult);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const sandbox = useSlice((s) => s.sandbox);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);

  const chosenIds = resolveSelectedSessionIds(selectedIds, candidates);
  const discoveryBlocked = isSessionDiscoveryBlocked(scanned, discoveryGranted, sandbox);
  const showEmptyHint = !scanned || (discoveryGranted && candidates.length === 0);

  const handleScan = () => {
    void dispatch({
      kind: "sessionImport.preview",
      sources: DEFAULT_SESSION_IMPORT_SOURCES,
    });
  };

  const handleApply = () => {
    if (chosenIds.length === 0) return;
    void dispatch({
      kind: "sessionImport.apply",
      candidateIds: chosenIds,
      targetProjectId: activeProjectId ?? undefined,
    });
    setSelectedIds([]);
  };

  const handleToggle = (candidateId: string) => {
    setSelectedIds((prev) => toggleSelectedId(prev, candidateId));
  };

  return (
    <section
      data-testid="solir-session-history-import-section"
      className="space-y-4 border-t border-border/60 pt-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <History className="size-4 shrink-0 text-primary" />
            <h3 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
              {t("market.sessionImportTitle")}
            </h3>
          </div>
          <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
            {t("market.sessionImportSubtitle")}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="solir-session-import-scan-btn"
          disabled={busy}
          onClick={handleScan}
        >
          {t("market.sessionImportScan")}
        </Button>
      </div>

      {discoveryBlocked && (
        <div
          data-testid="solir-session-import-discovery-needed"
          className="flex items-start gap-2 rounded-2xl bg-[color-mix(in_srgb,var(--warn)_9%,transparent)] px-4 py-3 text-xs text-foreground"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--warn)]" />
          <span>{t("market.sessionImportDiscoveryNeeded")}</span>
        </div>
      )}

      {showEmptyHint && (
        <div className="rounded-2xl border border-border/75 bg-card/85 px-6 py-7 text-center text-xs text-muted-foreground">
          {t("market.sessionImportEmpty")}
        </div>
      )}

      <SessionCandidatesChecklist
        candidates={candidates}
        selectedIds={selectedIds}
        busy={busy}
        canApply={chosenIds.length > 0}
        onToggle={handleToggle}
        onApply={handleApply}
      />

      {lastResult && <SessionImportResultBanner result={lastResult} />}
    </section>
  );
}
