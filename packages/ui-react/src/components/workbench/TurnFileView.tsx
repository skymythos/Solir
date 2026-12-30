import { lazy, Suspense, useCallback } from "react";
import { CodeXml, Eye, LoaderCircle, Minus, Plus, Search, WrapText } from "lucide-react";
import type { StaveState, WorkspaceTabDescriptor, TurnReference } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { editorText } from "../../primitives/editorSource";
import {
  detectRichPreviewKind,
  isDefaultPreviewKind,
  RichDocumentPreview,
} from "./review/RichDocumentPreview";
import { useTextSearch } from "../../primitives/useTextSearch";
import { CopyButton } from "../ui/CopyButton";
import { Button } from "../ui/button";
import { ToolBar, ToolButton, useToolKeys, useToolView } from "../ui/ToolChrome";
import { ToolFind, useToolFind } from "../ui/ToolFind";
import { SavedToolbar } from "./SavedToolbar";

const minimumZoom = 0.2;
const maximumZoom = 5;

const CodeMirrorEditor = lazy(() => import("../../primitives/CodeMirrorEditor"));
type Document = NonNullable<StaveState["turnFile"]>["document"];
interface Props {
  readonly tab: WorkspaceTabDescriptor;
  readonly turn: TurnReference;
}

function useSavedViewer(file: Document) {
  const { options, adjust } = useToolView();
  const kind = detectRichPreviewKind(file.path, file.mediaType);
  let preview = isDefaultPreviewKind(kind) && !file.highlightLine;
  if (options.mode) preview = options.mode === "preview";
  const find = useToolFind();
  const text = editorText(file.content ?? "");
  const result = useTextSearch((find.open && text) || "", find.flags);
  const showFind = () => {
    if (file.isBinary) return;
    find.show();
  };
  const keys = useToolKeys((event) => {
    if (file.isBinary || !(event.ctrlKey || event.metaKey)) return false;
    if (event.key.toLowerCase() !== "f") return false;
    showFind();
    return true;
  });
  return {
    options,
    adjust,
    kind,
    text,
    keys,
    showFind,
    find,
    result,
    preview: Boolean(kind && (file.isBinary || (preview && !find.open))),
  };
}

function savedLabel(linked?: boolean) {
  if (linked) return "repo.readonly";
  return "review.saved";
}
function SavedActions({
  file,
  model: m,
  linked,
}: {
  readonly file: Document;
  readonly model: ReturnType<typeof useSavedViewer>;
  readonly linked?: boolean;
}) {
  const { t } = useI18n();
  const zoom = m.options.zoom ?? 1;
  const label = t(savedLabel(linked));
  return (
    <ToolBar className="justify-start gap-0.5 border-none">
      <span className="mr-auto min-w-0 truncate text-muted-foreground">{label}</span>
      {m.preview && file.isBinary && (
        <>
          <ToolButton
            label={t("viewer.zoomOut")}
            disabled={zoom <= minimumZoom}
            onClick={() => m.adjust({ zoom: Math.max(minimumZoom, zoom - 0.2) })}
          >
            <Minus />
          </ToolButton>
          <ToolButton
            label={t("viewer.zoomIn")}
            disabled={zoom >= maximumZoom}
            onClick={() => m.adjust({ zoom: Math.min(maximumZoom, zoom + 0.2) })}
          >
            <Plus />
          </ToolButton>
        </>
      )}
      {!file.isBinary && (
        <>
          {m.kind && !m.preview && (
            <ToolButton
              label={t("review.showPreview")}
              onClick={() => {
                m.find.close();
                m.adjust({ mode: "preview" });
              }}
            >
              <Eye />
            </ToolButton>
          )}
          {m.preview && (
            <ToolButton label={t("review.showSource")} onClick={() => m.adjust({ mode: "source" })}>
              <CodeXml />
            </ToolButton>
          )}
          {!m.preview && (
            <ToolButton
              label={t("viewer.wrapToggle")}
              active={m.options.wrap}
              onClick={() => m.adjust({ wrap: !m.options.wrap })}
            >
              <WrapText />
            </ToolButton>
          )}
          <ToolButton label={t("tool.findFile")} active={m.find.open} onClick={m.showFind}>
            <Search />
          </ToolButton>
          <CopyButton content={file.content ?? ""} />
        </>
      )}
    </ToolBar>
  );
}

export function SavedContent({
  file,
  retry,
  linked,
}: {
  readonly file: Document;
  readonly retry: () => void;
  readonly linked?: boolean;
}) {
  const { t } = useI18n();
  const m = useSavedViewer(file);
  const { options, adjust, kind } = m;
  return (
    <div ref={m.keys} className="flex min-h-0 flex-1 flex-col">
      <SavedActions file={file} model={m} linked={linked} />
      {file.truncated && (
        <output className="p-2 text-xs text-muted-foreground">{t("review.savedTruncated")}</output>
      )}
      {file.redacted && (
        <output className="p-2 text-xs text-muted-foreground">{t("viewer.masked")}</output>
      )}
      <ToolFind
        find={m.find}
        result={m.result}
        onClose={m.find.close}
        label={t("tool.findFile")}
        advanced
        className="mx-2 mb-2 self-end"
      />
      {m.preview && kind && (
        <RichDocumentPreview
          filePath={file.path}
          kind={kind}
          onRetry={retry}
          content={file.content}
          rawBytes={file.rawBytes}
          mediaType={file.mediaType}
          zoom={options.zoom}
          initialPage={options.page}
          onPage={(page) => adjust({ page })}
        />
      )}
      {!m.preview && (
        <Suspense fallback={<output className="m-auto text-xs">{t("files.loading")}</output>}>
          <CodeMirrorEditor
            filePath={file.path}
            value={m.text}
            readOnly
            wrap={options.wrap}
            matches={m.result.hits}
            currentMatch={m.find.position}
            initialPosition={{ cursor: options.cursor ?? 0, scroll: options.scroll ?? 0 }}
            onLeave={adjust}
            highlightLine={file.highlightLine}
            ariaLabel={t("files.editorAria", { path: file.path })}
          />
        </Suspense>
      )}
    </div>
  );
}

export function TurnFileView({ tab, turn }: Props) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const file = useSlice(
    (s) =>
      s.turnFile?.viewKey === s.sessionViewKey && s.turnFile.tabId === tab.id && s.turnFile.document
  );
  const retry = useCallback(
    () => void dispatch({ kind: "review.snapshot", tabId: tab.id }),
    [dispatch, tab.id]
  );
  const read = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) retry();
    },
    [retry]
  );
  let content = (
    <output className="m-auto flex items-center gap-2 text-xs text-muted-foreground">
      <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
      {t("files.loading")}
    </output>
  );
  if (file && !file.loading) content = <SavedContent file={file} retry={retry} />;
  if (
    file &&
    (file.error ||
      (file.isBinary && (file.truncated || !detectRichPreviewKind(file.path, file.mediaType))))
  )
    content = (
      <output className="m-auto flex flex-col items-center gap-2 p-4 text-center text-sm text-muted-foreground">
        {t("review.snapshotUnavailable")}
        <Button variant="secondary" size="sm" onClick={retry}>
          {t("tool.retry")}
        </Button>
      </output>
    );
  return (
    <div
      ref={read}
      data-testid="solir-turn-file"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <SavedToolbar tab={tab} turn={turn} />
      {content}
    </div>
  );
}
