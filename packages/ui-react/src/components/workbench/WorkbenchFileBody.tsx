import { AlertCircle, FileCode2, Folder, Loader2 } from "lucide-react";
import type { WorkspaceFileNode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { CodeMirrorEditor } from "../../primitives/CodeMirrorEditor";
import { RichDocumentPreview, type RichPreviewKind } from "../../primitives/RichDocumentPreview";
import { ScrollArea } from "../ui/primitives";
import type { FileViewerMode } from "./WorkbenchFileHeader";

function formatFileSize(file: WorkspaceFileNode): string {
  if (file.kind === "file") return `${(file.size / 1024).toFixed(1)} KB`;
  return "dir";
}

function fileRowClass(isSelected: boolean): string {
  if (isSelected) return "border-border-strong bg-accent text-foreground font-medium";
  return "border-transparent text-foreground hover:border-border hover:bg-secondary/60";
}

export function FileListEntry({
  file,
  isSelected,
  onSelect,
}: {
  readonly file: WorkspaceFileNode;
  readonly isSelected: boolean;
  readonly onSelect: (path: string) => void;
}) {
  if (file.kind === "directory") {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 text-xs">
        <span className="inline-flex min-w-0 items-center gap-2">
          <Folder className="size-3.5 shrink-0 text-primary" />
          <span className="truncate font-mono text-foreground">{file.path}</span>
        </span>
        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
          {formatFileSize(file)}
        </span>
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid={`solir-file-row-${file.path}`}
      aria-pressed={isSelected}
      onClick={() => onSelect(file.path)}
      className={cn(
        "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
        fileRowClass(isSelected)
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate font-mono">{file.path}</span>
      </span>
      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
        {formatFileSize(file)}
      </span>
    </button>
  );
}

function fileListContainerClass(hasSelection: boolean): string {
  if (hasSelection) return "max-h-[36%] min-h-[84px] shrink-0";
  return "min-h-0 flex-1";
}

export function WorkbenchFileList({
  files,
  selectedFilePath,
  onSelect,
}: {
  readonly files: readonly WorkspaceFileNode[];
  readonly selectedFilePath: string | null;
  readonly onSelect: (path: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className={cn("overflow-hidden", fileListContainerClass(Boolean(selectedFilePath)))}>
      {files.length === 0 && (
        <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border bg-card/60 p-4 text-center text-xs text-muted-foreground">
          {t("files.emptyList")}
        </div>
      )}
      {files.length > 0 && (
        <ScrollArea className="h-full pr-1">
          <div className="space-y-1 pb-2">
            {files.map((file) => (
              <FileListEntry
                key={file.path}
                file={file}
                isSelected={selectedFilePath === file.path}
                onSelect={onSelect}
              />
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}

export interface WorkbenchFileBodyProps {
  readonly filePath: string | null;
  readonly content: string;
  readonly rawBytes: Uint8Array | null;
  readonly mediaType: string | null;
  readonly isBinary: boolean;
  readonly highlightLine: number | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly previewKind: RichPreviewKind | null;
  readonly viewMode: FileViewerMode;
  readonly canEdit: boolean;
  readonly onChange: (next: string) => void;
  readonly onSave: () => void;
}

export function WorkbenchFileBody(props: WorkbenchFileBodyProps) {
  const { t } = useI18n();
  if (!props.filePath) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
        {t("files.selectPrompt")}
      </div>
    );
  }
  if (props.loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        <span>{t("files.loading")}</span>
      </div>
    );
  }
  if (props.error) {
    return (
      <div
        role="alert"
        className="flex flex-1 flex-col items-center justify-center gap-1.5 p-4 text-center text-xs text-destructive"
      >
        <div className="inline-flex items-center gap-1.5 font-medium">
          <AlertCircle className="size-3.5 shrink-0" />
          <span>{t("files.readError")}</span>
        </div>
        <span className="max-w-full break-words font-mono text-[11px] text-muted-foreground">
          {props.error}
        </span>
      </div>
    );
  }
  if (props.viewMode === "preview" && props.previewKind) {
    return (
      <RichDocumentPreview
        filePath={props.filePath}
        kind={props.previewKind}
        content={props.content}
        rawBytes={props.rawBytes}
        mediaType={props.mediaType}
      />
    );
  }
  if (props.isBinary) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
        {t("files.binaryUnsupported")}
      </div>
    );
  }
  return (
    <CodeMirrorEditor
      filePath={props.filePath}
      value={props.content}
      readOnly={!props.canEdit}
      highlightLine={props.highlightLine}
      ariaLabel={t("files.editorAria", { path: props.filePath })}
      onChange={props.onChange}
      onSave={props.onSave}
    />
  );
}
