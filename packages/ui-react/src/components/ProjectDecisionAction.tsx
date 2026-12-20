import { useState } from "react";
import { Bookmark } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { Textarea } from "./ui/primitives";
import { Button } from "./ui/button";

function ProjectDecisionEditor({
  projectId,
  block,
  close,
}: {
  readonly projectId: string;
  readonly block: StreamBlock;
  readonly close: () => void;
}) {
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [value, setValue] = useState(block.content);
  const entry = useSlice((s) => s.projectMemoryByProjectId[projectId]);
  const saving = entry?.saving;
  const error = entry?.error;
  const busy = !entry || entry.loading || saving;
  const source =
    "solir://thread/" + encodeURIComponent(block.sessionId) + "#" + encodeURIComponent(block.id);
  const save = async () => {
    if (busy || !value.trim() || entry.error) return;
    const content = [entry.content, value.trim() + "\n" + source].filter(Boolean).join("\n\n");
    await dispatch({
      kind: "project.saveMemory",
      projectId,
      content,
      expectedRevision: entry.revision,
    });
    const updated = graph.getState().projectMemoryByProjectId[projectId];
    if (updated && !updated.error && updated.revision !== entry.revision) close();
  };
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("thread.saveDecision")}</DialogTitle>
          <DialogDescription>{t("projectKnowledge.memorySubtitle")}</DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label={t("thread.saveDecision")}
          value={value}
          rows={6}
          disabled={saving}
          className="max-h-[42dvh] text-[13px]"
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="break-all font-mono text-[11px] text-muted-foreground">{source}</div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>
            {t("newProject.cancel")}
          </Button>
          {error && (
            <Button onClick={() => void dispatch({ kind: "project.loadMemory", projectId })}>
              {t("projectKnowledge.reloadMemory")}
            </Button>
          )}
          {!error && (
            <Button disabled={busy || !value.trim()} onClick={() => void save()}>
              {t("projectKnowledge.saveMemory")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectDecisionAction({ block }: { readonly block: StreamBlock }) {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  const dispatch = useDispatch();
  const projectId = useSlice((s) => s.sessions.find((x) => x.id === block.sessionId)?.projectId);
  if (!projectId) return null;
  const show = () => {
    setOpen(true);
    void dispatch({ kind: "project.loadMemory", projectId });
  };
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        type="button"
        title={t("thread.saveDecision")}
        aria-label={t("thread.saveDecision")}
        data-testid="save-project-decision"
        onClick={show}
      >
        <Bookmark />
      </Button>
      {open && (
        <ProjectDecisionEditor block={block} projectId={projectId} close={() => setOpen(false)} />
      )}
    </>
  );
}
