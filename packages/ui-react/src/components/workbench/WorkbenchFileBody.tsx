import { Minus, Plus } from "lucide-react";
import { MarkdownToolbar } from "./MarkdownToolbar";
import { OfficeEditor } from "./OfficeEditor";
import { DelimitedEditor } from "./DelimitedEditor";
import { FileEditorActions } from "./FileEditorActions";
import { ToolButton } from "../ui/ToolChrome";
import { ChooseFile, UnreadableFile, UnsupportedFile } from "./FileUnavailable";
import { Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";
import { useI18n } from "../../i18n";
import { RichDocumentPreview } from "./review/RichDocumentPreview";
import { editorSource } from "../../primitives/editorSource";
import type { FileViewer } from "./useFileViewer";

const documentZoom = { minimum: 0.25, maximum: 4 } as const;

const CodeMirrorEditor = lazy(() => import("../../primitives/CodeMirrorEditor"));

function ZoomControls({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  if (m.kind !== "image" && m.kind !== "svg" && m.kind !== "pdf") return null;
  const zoom = m.options.zoom ?? 1;
  return (
    <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-border bg-popover/95 p-0.5 shadow-sm backdrop-blur-sm">
      <ToolButton
        label={t("viewer.zoomOut")}
        disabled={zoom <= documentZoom.minimum}
        onClick={() => m.adjust({ zoom: zoom - 0.25 })}
      >
        <Minus />
      </ToolButton>
      <ToolButton
        label={t("viewer.fit")}
        className="w-12 text-xs tabular-nums"
        onClick={() => m.adjust({ zoom: 1 })}
      >
        {Math.round(zoom * 100)}%
      </ToolButton>
      <ToolButton
        label={t("viewer.zoomIn")}
        disabled={zoom >= documentZoom.maximum}
        onClick={() => m.adjust({ zoom: zoom + 0.25 })}
      >
        <Plus />
      </ToolButton>
    </div>
  );
}

function Source({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const { matches, current } = {
    matches: m.result.hits,
    current: Math.max(0, Math.min(m.find.position, m.result.hits.length - 1)),
  };
  const { wrap, scroll = 0, cursor = 0 } = m.options;
  let blame: readonly import("@solir/stave").FileAttribution[] | undefined;
  if (m.blame && !m.dirty && typeof m.file.attribution === "object") blame = m.file.attribution;
  return (
    <Suspense fallback={<output className="p-3 text-xs">{t("files.loading")}</output>}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <FileEditorActions m={m}>
          {(selectionHost) => (
            <CodeMirrorEditor
              selectionHost={selectionHost}
              filePath={m.path}
              value={m.code}
              readOnly={!m.canEdit}
              tools={m.tools}
              wrap={wrap}
              matches={matches}
              currentMatch={current}
              blame={blame}
              original={m.comparison.original}
              onComparison={m.comparison.setPosition}
              initialPosition={{ cursor, scroll }}
              onLeave={m.adjust}
              ariaLabel={t("files.editorAria", { path: m.path })}
              onChange={(value, changes) => m.change(editorSource(m.text, value, changes))}
              onSave={m.save}
              reveal={m.file.reveal}
              highlightLine={m.file.highlightLine}
              className="min-w-0"
            />
          )}
        </FileEditorActions>
      </div>
    </Suspense>
  );
}

function Content({ m }: { m: FileViewer }) {
  if (m.file.isBinary && (!m.kind || m.file.truncated)) return <UnsupportedFile m={m} />;
  return (
    <>
      {m.mode !== "preview" && <Source m={m} />}
      {m.mode === "split" && <div className="w-px shrink-0 bg-border" />}
      {m.mode !== "source" && m.kind && (
        <div
          ref={m.preview}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <DocumentPreview m={m} />
          <ZoomControls m={m} />
        </div>
      )}
    </>
  );
}

export function WorkbenchFileBody({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  if (!m.path) return <ChooseFile m={m} />;
  if (m.file.loading)
    return (
      <output className="m-auto flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {t("files.loading")}
      </output>
    );
  if (m.file.error) return <UnreadableFile m={m} />;
  if (m.file.document) return <OfficeEditor m={m} model={m.file.document} key={m.path} />;
  if (m.kind === "markdown" && m.canEdit)
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {m.mode !== "preview" && <MarkdownToolbar key={m.path} m={m} />}
        <div className="flex min-h-0 min-w-0 flex-1">
          <Content m={m} />
        </div>
      </div>
    );
  return <Content m={m} />;
}

function DocumentPreview({ m }: { m: FileViewer }) {
  if (!m.kind) return null;
  if (m.canEdit && (m.kind === "csv" || m.kind === "tsv"))
    return <DelimitedEditor key={m.path} m={m} kind={m.kind} />;
  return (
    <RichDocumentPreview
      filePath={m.path}
      kind={m.kind}
      zoom={m.options.zoom}
      initialPage={m.page}
      onRetry={(!m.dirty && (() => m.load(m.path))) || undefined}
      onPage={m.setPage}
      content={m.text}
      rawBytes={m.file.rawBytes}
      mediaType={m.file.mediaType}
    />
  );
}
