import { useState } from "react";
import { AlertTriangle, CheckCircle2, Download } from "lucide-react";
import type {
  ConfigImportApplySummary,
  ConfigImportCandidateItem,
  ConfigImportPreviewSummary,
  SandboxState,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SessionHistoryImportSection } from "./SessionHistoryImportSection";

function toggleCandidateId(ids: readonly string[], targetId: string): readonly string[] {
  if (ids.includes(targetId)) {
    return ids.filter((id) => id !== targetId);
  }
  return [...ids, targetId];
}

function resolveChosenIds(
  selectedIds: readonly string[],
  candidates: readonly ConfigImportCandidateItem[]
): readonly string[] {
  const validIds = new Set(candidates.map((cand) => cand.id));
  const explicit = selectedIds.filter((id) => validIds.has(id));
  if (explicit.length > 0) return explicit;
  return candidates.filter((cand) => !cand.alreadyImported).map((cand) => cand.id);
}

function isDiscoveryBlocked(
  preview: ConfigImportPreviewSummary | null,
  sandbox: SandboxState | null
): boolean {
  if (preview) return !preview.discoveryGranted;
  if (sandbox) return !sandbox.discovery.allowPathScan;
  return false;
}

function ConfigImportCandidateRow({
  candidate,
  checked,
  onToggle,
}: {
  readonly candidate: ConfigImportCandidateItem;
  readonly checked: boolean;
  readonly onToggle: (id: string) => void;
}) {
  const { t } = useI18n();

  return (
    <label
      data-testid={`solir-import-candidate-${candidate.id}`}
      className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-foreground/[0.02]"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(candidate.id)}
        aria-label={candidate.name}
        className="mt-0.5 size-4 shrink-0 rounded border-border accent-primary"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-sans text-[13px] font-medium text-foreground">
            {candidate.name}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {candidate.alreadyImported && (
              <span className="text-xs font-medium text-[var(--ok)]">
                {t("market.importAlreadyDone")}
              </span>
            )}
            {candidate.requiresTrustApproval && (
              <Badge variant="warn" data-testid={`solir-import-trust-${candidate.id}`}>
                {t("market.importNeedsTrust")}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>{candidate.source}</span>
          <span aria-hidden="true">·</span>
          <span>{candidate.category}</span>
          {candidate.sourcePath && <span aria-hidden="true">·</span>}
          {candidate.sourcePath && (
            <span className="truncate font-mono">{candidate.sourcePath}</span>
          )}
        </div>

        {candidate.preview && (
          <p className="m-0 line-clamp-2 font-mono text-[11px] text-muted-foreground/80">
            {candidate.preview}
          </p>
        )}
      </div>
    </label>
  );
}

function ConfigImportApplyResult({ summary }: { readonly summary: ConfigImportApplySummary }) {
  const { t } = useI18n();

  return (
    <div
      data-testid="solir-import-apply-summary"
      className="space-y-1.5 rounded-2xl border border-border/75 bg-card/85 px-4 py-3 text-xs"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <CheckCircle2 className="size-4 shrink-0 text-[var(--ok)]" />
        <span>{t("market.importAppliedSummary", { count: summary.importedCount })}</span>
      </div>
      {summary.warnings.length > 0 && (
        <div className="space-y-1">
          {summary.warnings.map((warning) => (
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

export function ConfigImportPanel() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const preview = useSlice((s) => s.configImportPreview);
  const lastApply = useSlice((s) => s.configImportLastApply);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const sandbox = useSlice((s) => s.sandbox);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);

  const candidates = preview?.candidates ?? [];
  const chosenIds = resolveChosenIds(selectedIds, candidates);
  const discoveryBlocked = isDiscoveryBlocked(preview, sandbox);
  const showEmptyHint = !preview || (preview.discoveryGranted && candidates.length === 0);

  const handleScan = () => {
    void dispatch({
      kind: "configImport.preview",
      sources: ["claude", "codex", "antigravity", "desktop"],
    });
  };

  const handleApply = () => {
    if (chosenIds.length === 0) return;
    void dispatch({
      kind: "configImport.apply",
      candidateIds: chosenIds,
      targetProjectId: activeProjectId ?? undefined,
    });
    setSelectedIds([]);
  };

  const handleToggle = (candidateId: string) => {
    setSelectedIds((prev) => toggleCandidateId(prev, candidateId));
  };

  return (
    <div data-testid="solir-config-import-panel" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("market.importTitle")}
          </h2>
          <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
            {t("market.importSubtitle")}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={handleScan}>
          {t("market.importScan")}
        </Button>
      </div>

      {discoveryBlocked && (
        <div
          data-testid="solir-import-discovery-needed"
          className="flex items-start gap-2 rounded-2xl bg-[color-mix(in_srgb,var(--warn)_9%,transparent)] px-4 py-3 text-xs text-foreground"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--warn)]" />
          <span>{t("market.importDiscoveryNeeded")}</span>
        </div>
      )}

      {showEmptyHint && (
        <div className="rounded-2xl border border-border/75 bg-card/85 px-6 py-8 text-center text-xs text-muted-foreground">
          {t("market.importEmpty")}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="space-y-3">
          <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
            {candidates.map((cand) => (
              <ConfigImportCandidateRow
                key={cand.id}
                candidate={cand}
                checked={selectedIds.includes(cand.id)}
                onToggle={handleToggle}
              />
            ))}
          </div>
          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={chosenIds.length === 0} onClick={handleApply}>
              <Download className="size-3.5" />
              <span>{t("market.importApply")}</span>
            </Button>
          </div>
        </div>
      )}

      {lastApply && <ConfigImportApplyResult summary={lastApply} />}

      <SessionHistoryImportSection />
    </div>
  );
}
