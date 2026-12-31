import { formatFileSize } from "../../lib/units";
import { Eye, FileText, Trash2 } from "lucide-react";
import type { ProjectArtifactSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export function ArtifactListRow({
  artifact,
  onPreview,
  onDelete,
  onProducer,
}: {
  readonly artifact: ProjectArtifactSummary;
  readonly onPreview: () => void;
  readonly onDelete?: () => void;
  readonly onProducer?: () => void;
}) {
  const { t } = useI18n();
  const producer = artifact.producerTitle || artifact.producerThreadId;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-card/75 px-4 py-3 transition-colors hover:border-border-strong hover:bg-card">
      <button
        type="button"
        onClick={onPreview}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
      >
        <FileText className="size-4 shrink-0 text-primary/80" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-sans text-[13.5px] font-medium text-foreground">
              {artifact.title}
            </span>
            {producer && !onProducer && (
              <Badge variant="secondary" className="text-[10.5px]">
                {t("projectKnowledge.byProducer", { producer })}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <span className="truncate">{artifact.path}</span>
            <span>·</span>
            <span>{formatFileSize(artifact.size)}</span>
          </div>
        </div>
      </button>
      {onProducer && (
        <button
          type="button"
          data-testid={"artifact-producer-" + artifact.producerThreadId}
          aria-label={t("threads.openDetails", { title: producer })}
          title={t("threads.openOrigin")}
          onClick={onProducer}
          className="max-w-full cursor-pointer truncate rounded-md bg-secondary px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          {t("projectKnowledge.byProducer", { producer })}
        </button>
      )}
      {onDelete && (
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={onPreview}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <Eye className="size-3" />
            <span>{t("projectKnowledge.previewArtifact")}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("sidebar.deleteChat")}
            onClick={onDelete}
            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      )}
    </div>
  );
}
