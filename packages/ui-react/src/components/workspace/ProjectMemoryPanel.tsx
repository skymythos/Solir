import { useState } from "react";
import { RefreshCw, Save } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

function resolveSaveLabel(
  saving: boolean,
  t: (k: "projectKnowledge.savingMemory" | "projectKnowledge.saveMemory") => string
): string {
  if (saving) return t("projectKnowledge.savingMemory");
  return t("projectKnowledge.saveMemory");
}

function resolveRevisionCaption(
  revision: string,
  t: (k: "projectKnowledge.memoryRevision", vars?: Record<string, string>) => string
): string {
  if (!revision) return "";
  return t("projectKnowledge.memoryRevision", { revision });
}

export function ProjectMemoryPanel({ project }: { readonly project: WorkspaceProject }) {
  const projectId = project.id;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const entry = useSlice((s) => s.projectMemoryByProjectId[projectId]);
  const [draft, setDraft] = useState<string>();
  if (!entry) return null;
  const { revision, error } = entry;
  const saving = Boolean(entry.saving);
  const busy = saving || Boolean(entry.loading);
  const content = draft ?? entry.content;
  const dirty = content !== entry.content;

  const handleSave = () => {
    void dispatch({
      kind: "project.saveMemory",
      projectId,
      content,
      expectedRevision: revision,
    });
  };

  const handleReload = () => {
    setDraft(undefined);
    void dispatch({ kind: "project.loadMemory", projectId });
  };

  const saveDisabled = busy || !dirty;
  const revText = resolveRevisionCaption(revision, t);

  return (
    <div className="space-y-3 rounded-2xl border border-border/80 bg-card/75 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="font-sans text-sm font-semibold text-foreground">
            {t("projectKnowledge.memoryTitle")}
          </h3>
          <p className="text-xs text-muted-foreground">{t("projectKnowledge.memorySubtitle")}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || dirty}
            onClick={handleReload}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <RefreshCw className="size-3" />
            <span>{t("projectKnowledge.reloadMemory")}</span>
          </Button>
          <Button
            size="sm"
            disabled={saveDisabled}
            onClick={handleSave}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <Save className="size-3" />
            <span>{resolveSaveLabel(saving, t)}</span>
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/35 bg-destructive/8 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      <textarea
        data-testid="solir-project-memory-editor"
        value={content}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={t("projectKnowledge.memoryPlaceholder")}
        rows={12}
        className="min-h-[240px] w-full resize-y rounded-xl border border-border bg-background/85 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-primary/60"
      />

      {revText && <p className="font-mono text-[11px] text-muted-foreground">{revText}</p>}
    </div>
  );
}
