import { AlertCircle, Copy, FileCode2, Folder, Loader2 } from "lucide-react";
import type { UnifiedAnnotationSourceName, WorkspaceFileNode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { InlineFileAnnotationBar, UnifiedAnnotationTray } from "./UnifiedAnnotationTray";

function detectFileAnnotationSource(path: string): UnifiedAnnotationSourceName {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "markdown";
  return "diff";
}

function formatFileSize(file: WorkspaceFileNode): string {
  if (file.kind === "file") return `${(file.size / 1024).toFixed(1)} KB`;
  return "dir";
}

function fileRowClass(isSelected: boolean): string {
  if (isSelected) return "border-border-strong bg-accent text-foreground font-medium";
  return "border-transparent text-foreground hover:border-border hover:bg-secondary/60";
}

function fileListContainerClass(hasSelection: boolean): string {
  if (hasSelection) return "max-h-[40%] min-h-[96px] shrink-0";
  return "min-h-0 flex-1";
}

interface FileListEntryProps {
  readonly file: WorkspaceFileNode;
  readonly isSelected: boolean;
  readonly onSelect: (path: string) => void;
}

function FileListEntry({ file, isSelected, onSelect }: FileListEntryProps) {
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

interface CodeViewerBodyProps {
  readonly filePath: string | null;
  readonly content: string | null;
  readonly highlightLine: number | null;
  readonly loading: boolean;
  readonly error: string | null;
}

function lineRowHighlightClass(isHighlighted: boolean): string {
  if (isHighlighted) return "bg-primary/15 ring-1 ring-inset ring-primary/35";
  return "";
}

function CodeViewerBody({ filePath, content, highlightLine, loading, error }: CodeViewerBodyProps) {
  const { t } = useI18n();

  if (!filePath) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
        {t("files.selectPrompt")}
      </div>
    );
  }
  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        <span>{t("files.loading")}</span>
      </div>
    );
  }
  if (error) {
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
          {error}
        </span>
      </div>
    );
  }
  if (content === null || content.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
        {t("files.emptyFile")}
      </div>
    );
  }

  const lines = content.split("\n");
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div
        data-testid="solir-code-viewer-content"
        className="solir-thin-scroll overflow-x-auto py-1 font-mono text-[11px] leading-5"
      >
        {lines.map((line, idx) => {
          const lineNumber = idx + 1;
          const isHighlighted = highlightLine === lineNumber;
          return (
            <div
              key={`${filePath}:${idx}`}
              data-highlighted-line={isHighlighted || undefined}
              className={cn("flex min-w-max items-stretch", lineRowHighlightClass(isHighlighted))}
            >
              <span className="w-10 shrink-0 select-none border-r border-border/50 px-2 text-right text-[10px] text-muted-foreground/80">
                {lineNumber}
              </span>
              <span className="whitespace-pre px-2.5 text-foreground/90">{line}</span>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}

export function WorkbenchFileViewer() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const files = useSlice((s) => s.files);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const selectedFilePath = useSlice((s) => s.selectedFilePath);
  const selectedFileContent = useSlice((s) => s.selectedFileContent);
  const selectedFileHighlightLine = useSlice((s) => s.selectedFileHighlightLine);
  const selectedFileLoading = useSlice((s) => s.selectedFileLoading);
  const selectedFileError = useSlice((s) => s.selectedFileError);

  const handleSelectFile = (path: string) => {
    void dispatch({ kind: "project.readFile", projectId: activeProjectId ?? undefined, path });
  };

  let lineCount = 0;
  if (selectedFileContent && selectedFileContent.length > 0) {
    lineCount = selectedFileContent.split("\n").length;
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden">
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
                  onSelect={handleSelectFile}
                />
              ))}
            </div>
          </ScrollArea>
        )}
      </div>

      <div
        data-testid="solir-code-viewer"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        {selectedFilePath && (
          <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/50 px-2.5 py-1.5 text-xs">
            <span className="min-w-0 truncate font-mono font-medium text-foreground">
              {selectedFilePath}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {lineCount > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {t("files.linesCount", { count: lineCount })}
                </span>
              )}
              {selectedFileContent !== null && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("files.copyAria")}
                  title={t("files.copyAria")}
                  onClick={() =>
                    void dispatch({
                      kind: "ui.copyText",
                      text: selectedFileContent,
                      label: selectedFilePath,
                    })
                  }
                >
                  <Copy className="size-3" />
                </Button>
              )}
            </div>
          </div>
        )}
        <CodeViewerBody
          filePath={selectedFilePath}
          content={selectedFileContent}
          highlightLine={selectedFileHighlightLine}
          loading={selectedFileLoading}
          error={selectedFileError}
        />
        {selectedFilePath && (
          <InlineFileAnnotationBar
            source={detectFileAnnotationSource(selectedFilePath)}
            targetPath={selectedFilePath}
            content={selectedFileContent}
          />
        )}
      </div>

      <UnifiedAnnotationTray />
    </div>
  );
}
