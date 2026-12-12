import { useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FolderSync, ShieldAlert } from "lucide-react";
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
      className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-card p-3 transition-colors hover:border-border-strong"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(candidate.id)}
        aria-label={candidate.name}
        className="mt-0.5 size-4 shrink-0 rounded border-border accent-primary"
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-sans text-xs font-semibold text-foreground">{candidate.name}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">{candidate.source}</Badge>
            <Badge variant="secondary">{candidate.category}</Badge>
            {candidate.alreadyImported && (
              <Badge variant="ok">{t("market.importAlreadyDone")}</Badge>
            )}
            {candidate.requiresTrustApproval && (
              <Badge variant="warn" data-testid={`solir-import-trust-${candidate.id}`}>
                <ShieldAlert className="size-3" />
                <span>{t("market.importNeedsTrust")}</span>
              </Badge>
            )}
          </div>
        </div>

        {candidate.sourcePath && (
          <div className="truncate font-mono text-[11px] text-muted-foreground">
            {candidate.sourcePath}
          </div>
        )}

        {candidate.preview && (
          <p className="line-clamp-2 rounded-md border border-border/60 bg-secondary/35 px-2 py-1 font-mono text-[11px] text-muted-foreground">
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
      className="space-y-2 rounded-xl border border-border bg-secondary/35 p-3 text-xs"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <CheckCircle2 className="size-4 shrink-0 text-[var(--ok)]" />
        <span>{t("market.importAppliedSummary", { count: summary.importedCount })}</span>
      </div>
      {summary.warnings.length > 0 && (
        <div className="space-y-1">
          {summary.warnings.map((warning) => (
            <div key={warning} className="flex items-start gap-1.5 text-[11px] text-[var(--warn)]">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" />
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
    void dispatch({ kind: "configImport.preview", sources: ["claude", "codex"] });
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
    <div data-testid="solir-config-import-panel" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <FolderSync className="size-4 shrink-0 text-primary" />
            <h2 className="font-sans text-sm font-semibold text-foreground">
              {t("market.importTitle")}
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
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
          className="flex items-start gap-2 rounded-xl border border-[var(--warn)]/40 bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] p-3 text-xs text-foreground"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--warn)]" />
          <span>{t("market.importDiscoveryNeeded")}</span>
        </div>
      )}

      {showEmptyHint && (
        <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center text-xs text-muted-foreground">
          {t("market.importEmpty")}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="space-y-2.5">
          {candidates.map((cand) => (
            <ConfigImportCandidateRow
              key={cand.id}
              candidate={cand}
              checked={selectedIds.includes(cand.id)}
              onToggle={handleToggle}
            />
          ))}
          <div className="flex justify-end pt-1">
            <Button type="button" size="sm" disabled={chosenIds.length === 0} onClick={handleApply}>
              <Download className="size-3.5" />
              <span>{t("market.importApply")}</span>
            </Button>
          </div>
        </div>
      )}

      {lastApply && <ConfigImportApplyResult summary={lastApply} />}
    </div>
  );
}
