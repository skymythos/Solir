import { formatFileSize } from "../../lib/units";
import { Eye, FileText, RefreshCw, Trash2, X } from "lucide-react";
import type { ProjectArtifactSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { MarkdownContent } from "../MarkdownContent";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const EMPTY_ARTIFACTS: readonly ProjectArtifactSummary[] = Object.freeze([]);

function isMarkdownArtifact(path: string, mediaType: string | null): boolean {
  const lowerPath = path.toLowerCase();
  if (lowerPath.endsWith(".md") || lowerPath.endsWith(".markdown")) return true;
  if (mediaType && mediaType.toLowerCase().includes("markdown")) return true;
  return false;
}

function ArtifactPreviewBody({
  path,
  content,
  mediaType,
  isText,
}: {
  readonly path: string;
  readonly content: string;
  readonly mediaType: string | null;
  readonly isText: boolean;
}) {
  const { t } = useI18n();
  if (!isText) {
    return (
      <div className="px-4 py-3 text-xs text-muted-foreground">
        {t("projectKnowledge.binaryArtifactNotice", {
          mediaType: mediaType ?? "application/octet-stream",
          path,
        })}
      </div>
    );
  }
  if (isMarkdownArtifact(path, mediaType)) {
    return (
      <div className="max-h-[360px] overflow-auto px-4 py-3">
        <MarkdownContent content={content} />
      </div>
    );
  }
  return (
    <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] px-4 py-3 font-mono text-xs leading-relaxed text-foreground/90">
      {content}
    </pre>
  );
}

function ArtifactPreviewCard({
  selectedPath,
  content,
  mediaType,
  isText,
  truncated,
  loading,
  error,
  onClose,
}: {
  readonly selectedPath: string;
  readonly content: string | null;
  readonly mediaType: string | null;
  readonly isText: boolean;
  readonly truncated: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-testid="solir-artifact-preview-card"
      className="overflow-hidden rounded-2xl border border-border bg-card/90"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
        <span className="truncate font-mono text-xs font-medium text-foreground">
          {selectedPath}
        </span>
        <Button size="sm" variant="ghost" onClick={onClose} className="h-6 gap-1 px-2 text-xs">
          <X className="size-3" />
          <span>{t("projectKnowledge.closePreview")}</span>
        </Button>
      </div>
      {loading && (
        <div className="px-4 py-3 text-xs text-muted-foreground">{t("files.loading")}</div>
      )}
      {error && <div className="px-4 py-3 text-xs text-destructive">{error}</div>}
      {truncated && (
        <div className="border-b border-border/60 bg-secondary/40 px-4 py-1.5 text-[11px] text-muted-foreground">
          {t("projectKnowledge.truncatedNotice")}
        </div>
      )}
      {content !== null && !loading && !error && (
        <ArtifactPreviewBody
          path={selectedPath}
          content={content}
          mediaType={mediaType}
          isText={isText}
        />
      )}
    </div>
  );
}

function ArtifactListRow({
  artifact,
  onPreview,
  onDelete,
}: {
  readonly artifact: ProjectArtifactSummary;
  readonly onPreview: () => void;
  readonly onDelete?: () => void;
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
            {producer && (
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

export function ProjectArtifactsPanel({
  project,
  compact,
}: {
  readonly project: WorkspaceProject;
  readonly compact?: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const artifacts = useSlice((s) => s.projectArtifactsByProjectId[project.id] ?? EMPTY_ARTIFACTS);
  const selectedPath = useSlice(
    (s) => s.artifactRequest?.projectId === project.id && s.selectedArtifactPath
  );
  const selectedContent = useSlice((s) => s.selectedArtifactContent);
  const selectedMediaType = useSlice((s) => s.selectedArtifactMediaType);
  const selectedTruncated = useSlice((s) => s.selectedArtifactTruncated);
  const selectedLoading = useSlice((s) => s.selectedArtifactLoading);
  const selectedError = useSlice((s) => s.selectedArtifactError);
  const selectedMeta = artifacts.find((it) => it.path === selectedPath);
  const selectedIsText = selectedMeta?.text ?? true;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="font-sans text-sm font-semibold text-foreground">
            {t("projectKnowledge.artifactsTitle")}
          </h3>
          <p className="text-xs text-muted-foreground">{t("projectKnowledge.artifactsSubtitle")}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void dispatch({ kind: "project.loadArtifacts", projectId: project.id })}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <RefreshCw className="size-3" />
          <span>{t("projectKnowledge.reloadMemory")}</span>
        </Button>
      </div>

      {selectedPath && (
        <ArtifactPreviewCard
          selectedPath={selectedPath}
          content={selectedContent}
          mediaType={selectedMediaType}
          isText={selectedIsText}
          truncated={selectedTruncated}
          loading={selectedLoading}
          error={selectedError}
          onClose={() => void dispatch({ kind: "project.clearSelectedArtifact" })}
        />
      )}

      {artifacts.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border bg-card/55 p-6 text-center">
          <FileText className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("projectKnowledge.emptyArtifacts")}
          </p>
        </div>
      )}

      {artifacts.length > 0 && (
        <div className="space-y-2">
          {artifacts.map((art) => (
            <ArtifactListRow
              key={art.path}
              artifact={art}
              onPreview={() =>
                void dispatch({
                  kind: "project.readArtifact",
                  projectId: project.id,
                  path: art.path,
                })
              }
              onDelete={
                (!compact &&
                  (() =>
                    void dispatch({
                      kind: "project.deleteArtifact",
                      projectId: project.id,
                      path: art.path,
                    }))) ||
                undefined
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
