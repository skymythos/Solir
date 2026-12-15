import { useState } from "react";
import type { UnifiedAnnotationSourceName, WorkspaceProject } from "@solir/protocol";
import {
  detectRichPreviewKind,
  isDefaultPreviewKind,
  type RichPreviewKind,
} from "../../primitives/RichDocumentPreview";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { InlineFileAnnotationBar, UnifiedAnnotationTray } from "./UnifiedAnnotationTray";
import { WorkbenchFileBody, WorkbenchFileList } from "./WorkbenchFileBody";
import { WorkbenchFileHeader, type FileViewerMode } from "./WorkbenchFileHeader";
import { WorkbenchFileTreeBar } from "./WorkbenchFileTreeBar";

function resolveHostFilePath(
  projects: readonly WorkspaceProject[],
  activeProjectId: string | null,
  filePath: string
): string {
  if (!filePath) return "";
  if (filePath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(filePath)) return filePath;
  const project = projects.find((item) => item.id === activeProjectId);
  const rootDir = project?.dir.replace(/\/+$/, "") ?? "";
  if (!rootDir) return filePath;
  const rel = filePath.replace(/^\/+/, "");
  return `${rootDir}/${rel}`;
}

interface EditorDraftState {
  readonly filePath: string | null;
  readonly baseContent: string | null;
  readonly baseRevision: string | null;
  readonly draft: string;
}

interface ViewModeOverride {
  readonly filePath: string | null;
  readonly mode: FileViewerMode;
}

function detectFileAnnotationSource(path: string): UnifiedAnnotationSourceName {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "markdown";
  return "diff";
}

function resolveEffectiveDraft(
  state: EditorDraftState,
  filePath: string | null,
  content: string | null,
  revision: string | null
): string {
  if (
    state.filePath === filePath &&
    state.baseContent === content &&
    state.baseRevision === revision
  ) {
    return state.draft;
  }
  return content ?? "";
}

function resolveViewMode(
  override: ViewModeOverride,
  filePath: string | null,
  previewKind: RichPreviewKind | null,
  isBinary: boolean
): FileViewerMode {
  if (!previewKind) return "source";
  if (isBinary) return "preview";
  if (override.filePath === filePath) return override.mode;
  if (isDefaultPreviewKind(previewKind)) return "preview";
  return "source";
}

function countContentLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split("\n").length;
}

function useFileViewerModel() {
  const dispatch = useDispatch();
  const files = useSlice((s) => s.files);
  const projects = useSlice((s) => s.projects);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const selectedFilePath = useSlice((s) => s.selectedFilePath);
  const selectedFileContent = useSlice((s) => s.selectedFileContent);
  const selectedFileRevision = useSlice((s) => s.selectedFileRevision);
  const selectedFileMediaType = useSlice((s) => s.selectedFileMediaType);
  const selectedFileIsBinary = useSlice((s) => s.selectedFileIsBinary);
  const selectedFileRawBytes = useSlice((s) => s.selectedFileRawBytes);
  const selectedFileSaving = useSlice((s) => s.selectedFileSaving);
  const selectedFileConflict = useSlice((s) => s.selectedFileConflict);
  const selectedFileHighlightLine = useSlice((s) => s.selectedFileHighlightLine);
  const selectedFileLoading = useSlice((s) => s.selectedFileLoading);
  const selectedFileError = useSlice((s) => s.selectedFileError);

  const [draftState, setDraftState] = useState<EditorDraftState>({
    filePath: null,
    baseContent: null,
    baseRevision: null,
    draft: "",
  });
  const [modeOverride, setModeOverride] = useState<ViewModeOverride>({
    filePath: null,
    mode: "source",
  });

  const previewKind = detectRichPreviewKind(selectedFilePath, selectedFileMediaType);
  const viewMode = resolveViewMode(
    modeOverride,
    selectedFilePath,
    previewKind,
    selectedFileIsBinary
  );
  const currentText = resolveEffectiveDraft(
    draftState,
    selectedFilePath,
    selectedFileContent,
    selectedFileRevision
  );
  const canEdit = Boolean(activeProjectId && selectedFilePath) && !selectedFileIsBinary;
  const isDirty = canEdit && currentText !== (selectedFileContent ?? "");

  const updateDraft = (draft: string) =>
    setDraftState({
      filePath: selectedFilePath,
      baseContent: selectedFileContent,
      baseRevision: selectedFileRevision,
      draft,
    });

  const handleSave = () => {
    if (!activeProjectId || !selectedFilePath || !isDirty || selectedFileSaving) return;
    void dispatch({
      kind: "file.save",
      projectId: activeProjectId,
      relPath: selectedFilePath,
      content: currentText,
      expectedRevision: selectedFileRevision ?? undefined,
    });
  };

  const handleReload = () => {
    if (!selectedFilePath) return;
    updateDraft(selectedFileContent ?? "");
    void dispatch({
      kind: "project.readFile",
      projectId: activeProjectId ?? undefined,
      path: selectedFilePath,
    });
  };

  return {
    dispatch,
    files,
    projects,
    activeProjectId,
    selectedFilePath,
    selectedFileContent,
    selectedFileMediaType,
    selectedFileIsBinary,
    selectedFileRawBytes,
    selectedFileSaving,
    selectedFileConflict,
    selectedFileHighlightLine,
    selectedFileLoading,
    selectedFileError,
    previewKind,
    viewMode,
    currentText,
    canEdit,
    isDirty,
    updateDraft,
    setViewMode: (mode: FileViewerMode) => setModeOverride({ filePath: selectedFilePath, mode }),
    handleSave,
    handleReload,
  };
}

export function WorkbenchFileViewer() {
  const m = useFileViewerModel();

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden">
      <WorkbenchFileTreeBar projectId={m.activeProjectId} selectedFilePath={m.selectedFilePath} />
      <WorkbenchFileList
        files={m.files}
        selectedFilePath={m.selectedFilePath}
        onSelect={(path) =>
          void m.dispatch({
            kind: "project.readFile",
            projectId: m.activeProjectId ?? undefined,
            path,
          })
        }
      />
      <div
        data-testid="solir-code-viewer"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        {m.selectedFilePath && (
          <WorkbenchFileHeader
            filePath={m.selectedFilePath}
            hostTargetPath={resolveHostFilePath(m.projects, m.activeProjectId, m.selectedFilePath)}
            lineCount={countContentLines(m.currentText)}
            isBinary={m.selectedFileIsBinary}
            isDirty={m.isDirty}
            saving={m.selectedFileSaving}
            conflict={m.selectedFileConflict}
            previewKind={m.previewKind}
            viewMode={m.viewMode}
            canSave={m.canEdit}
            canCopy={!m.selectedFileIsBinary && m.currentText.length > 0}
            onChangeMode={m.setViewMode}
            onSave={m.handleSave}
            onRevert={() => m.updateDraft(m.selectedFileContent ?? "")}
            onReload={m.handleReload}
            onCopy={() =>
              void m.dispatch({
                kind: "ui.copyText",
                text: m.currentText,
                label: m.selectedFilePath ?? "",
              })
            }
          />
        )}
        <WorkbenchFileBody
          filePath={m.selectedFilePath}
          content={m.currentText}
          rawBytes={m.selectedFileRawBytes}
          mediaType={m.selectedFileMediaType}
          isBinary={m.selectedFileIsBinary}
          highlightLine={m.selectedFileHighlightLine}
          loading={m.selectedFileLoading}
          error={m.selectedFileError}
          previewKind={m.previewKind}
          viewMode={m.viewMode}
          canEdit={m.canEdit}
          onChange={m.updateDraft}
          onSave={m.handleSave}
        />
        {m.selectedFilePath && (
          <InlineFileAnnotationBar
            source={detectFileAnnotationSource(m.selectedFilePath)}
            targetPath={m.selectedFilePath}
            content={m.selectedFileContent}
          />
        )}
      </div>
      <UnifiedAnnotationTray />
    </div>
  );
}
