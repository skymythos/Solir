import { useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

interface Candidate {
  readonly id: string;
  readonly alreadyImported: boolean;
}

function toggleCandidateId(ids: readonly string[], targetId: string): readonly string[] {
  if (ids.includes(targetId)) {
    return ids.filter((id) => id !== targetId);
  }
  return [...ids, targetId];
}

function resolveChosenIds(
  selectedIds: readonly string[],
  candidates: readonly Candidate[]
): readonly string[] {
  const validIds = new Set(candidates.map((cand) => cand.id));
  const explicit = selectedIds.filter((id) => validIds.has(id));
  if (explicit.length > 0) return explicit;
  return candidates.filter((cand) => !cand.alreadyImported).map((cand) => cand.id);
}

export function useImportSelection(
  candidates: readonly Candidate[],
  scanned: boolean,
  granted: boolean,
  kind: "configImport.apply" | "sessionImport.apply"
) {
  const dispatch = useDispatch();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const allowScan = useSlice((s) => s.sandbox?.discovery.allowPathScan);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const chosenIds = resolveChosenIds(selectedIds, candidates);
  let discoveryBlocked = allowScan === false;
  if (scanned) discoveryBlocked = !granted;
  const handleApply = () => {
    if (chosenIds.length === 0) return;
    void dispatch({ kind, candidateIds: chosenIds, targetProjectId: activeProjectId ?? undefined });
    setSelectedIds([]);
  };
  const handleToggle = (id: string) => setSelectedIds((prev) => toggleCandidateId(prev, id));
  const showEmptyHint = !scanned || (granted && candidates.length === 0);
  return { selectedIds, chosenIds, discoveryBlocked, showEmptyHint, handleApply, handleToggle };
}

export function CandidateChoice({
  testId,
  id,
  checked,
  onToggle,
  label,
  children,
}: {
  readonly testId: string;
  readonly id: string;
  readonly checked: boolean;
  readonly onToggle: (id: string) => void;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <label
      data-testid={testId}
      className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-foreground/[0.02]"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(id)}
        aria-label={label}
        className="mt-0.5 size-4 shrink-0 rounded border-border accent-primary"
      />
      <div className="min-w-0 flex-1 space-y-1">{children}</div>
    </label>
  );
}

export function ImportWarnings({ warnings }: { readonly warnings: readonly string[] }) {
  if (!warnings.length) return null;
  return (
    <div className="space-y-1">
      {warnings.map((warning) => (
        <div key={warning} className="flex items-start gap-1.5 text-xs text-[var(--warn)]">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{warning}</span>
        </div>
      ))}
    </div>
  );
}
