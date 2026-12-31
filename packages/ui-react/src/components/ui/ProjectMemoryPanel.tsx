import { useState } from "react";
import { RefreshCw, Save } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { Button } from "./button";
import {
  joinKnowledge,
  projectGoalLimit,
  reservedHeading,
  splitKnowledge,
  type ProjectKnowledge,
} from "./projectMemoryContent";

type Draft = ProjectKnowledge & { readonly base: string };
type Entry = StaveState["projectMemoryByProjectId"][string];

function saveLabel(entry: Entry, value: ProjectKnowledge, original: ProjectKnowledge) {
  if (entry.saving) return "projectKnowledge.savingMemory";
  if (value.goal !== original.goal) return "projectKnowledge.saveBoth";
  if (value.notes === original.notes) return "projectKnowledge.saveMemory";
  if (value.instructions === original.instructions) return "projectKnowledge.saveNotes";
  return "projectKnowledge.saveBoth";
}

export function ProjectMemoryPanel({ project }: { readonly project: WorkspaceProject }) {
  const entry = useSlice((s) => s.projectMemoryByProjectId[project.id]);
  if (!entry) return null;
  return <KnowledgeEditor key={project.id} projectId={project.id} entry={entry} />;
}

const instructionLimit = 16_000;

function sameKnowledge(a: ProjectKnowledge, b: ProjectKnowledge) {
  return (
    (a.goal ?? "") === (b.goal ?? "") && a.instructions === b.instructions && a.notes === b.notes
  );
}

function useEditIssue(value: ProjectKnowledge, conflict: boolean) {
  const { t } = useI18n();
  if (conflict) return t("projectKnowledge.conflict");
  if (Array.from(value.goal ?? "").length > projectGoalLimit)
    return t("projectKnowledge.goalLimit");
  if (Array.from(value.instructions).length > instructionLimit)
    return t("projectKnowledge.instructionLimit");
  if (reservedHeading(value.instructions)) return t("projectKnowledge.reserved");
}

function useEditState(entry: Entry, draft?: Draft) {
  const original = splitKnowledge(entry.content);
  const value = draft ?? original;
  const dirty = !sameKnowledge(value, original);
  const conflict = dirty && draft?.base !== entry.revision;
  const issue = useEditIssue(value, conflict);
  const busy = Boolean(entry.saving || entry.loading);
  return {
    original,
    value,
    dirty,
    busy,
    issue,
    disabled: busy || !dirty || !!issue,
  };
}

interface EditorProps {
  readonly projectId: string;
  readonly entry: Entry;
}

function KnowledgeEditor({ projectId, entry }: EditorProps) {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft>();
  const { original, value, dirty, busy, issue, disabled } = useEditState(entry, draft);
  const edit = (patch: Partial<ProjectKnowledge>) => {
    const next = { ...value, ...patch };
    if (sameKnowledge(next, original)) return setDraft(undefined);
    setDraft({ ...next, base: draft?.base ?? entry.revision });
  };
  const save = async () => {
    if (!draft || disabled) return;
    const content = joinKnowledge(draft);
    await dispatch({
      kind: "project.saveMemory",
      projectId,
      content,
      expectedRevision: draft.base || "absent",
    });
    const saved = graph.getState().projectMemoryByProjectId[projectId];
    if (saved?.content === content && !saved.error) setDraft(undefined);
  };
  const reload = () => {
    setDraft(undefined);
    void dispatch({ kind: "project.loadMemory", projectId });
  };
  const error = entry.error || issue;
  return (
    <div className="space-y-4 rounded-2xl border border-border/80 bg-card/75 p-4">
      <KnowledgeField
        title={t("projectKnowledge.goal")}
        hint={t("projectKnowledge.goalHint")}
        testId="solir-project-goal-editor"
        value={value.goal ?? ""}
        disabled={busy}
        rows={2}
        onChange={(goal) => edit({ goal })}
      />
      <KnowledgeField
        title={t("projectKnowledge.memoryTitle")}
        hint={t("projectKnowledge.memorySubtitle")}
        placeholder={t("projectKnowledge.memoryPlaceholder")}
        testId="solir-project-memory-editor"
        value={value.instructions}
        disabled={busy}
        onChange={(instructions) => edit({ instructions })}
      />
      <KnowledgeField
        title={t("projectKnowledge.notesTitle")}
        hint={t("projectKnowledge.notesHint")}
        testId="solir-project-notes-editor"
        value={value.notes}
        disabled={busy}
        onChange={(notes) => edit({ notes })}
      />
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/35 bg-destructive/8 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={reload}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <RefreshCw className="size-3" />
          {t((dirty && "projectKnowledge.discard") || "projectKnowledge.reloadMemory")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={() => void save()}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <Save className="size-3" />
          {t(saveLabel(entry, value, original))}
        </Button>
      </div>
    </div>
  );
}

function KnowledgeField({
  title,
  hint,
  value,
  placeholder,
  testId,
  rows = 5,
  disabled,
  onChange,
}: {
  readonly title: string;
  readonly hint: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly testId: string;
  readonly rows?: number;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1">
      <span className="font-sans text-sm font-semibold text-foreground">{title}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
      <textarea
        data-testid={testId}
        value={value}
        disabled={disabled}
        aria-label={title}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={rows}
        className="mt-1 w-full resize-y rounded-xl border border-border bg-background/85 p-3 text-[13px] leading-relaxed text-foreground outline-none focus:border-primary/60"
      />
    </label>
  );
}
