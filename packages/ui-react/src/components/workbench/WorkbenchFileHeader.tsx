import { AlertTriangle, Code2, Copy, Eye, Loader2, RotateCcw, Save } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import type { RichPreviewKind } from "../../primitives/RichDocumentPreview";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { OpenInHostMenu } from "./OpenInHostMenu";

export type FileViewerMode = "preview" | "source";

export interface WorkbenchFileHeaderProps {
  readonly filePath: string;
  readonly hostTargetPath?: string;
  readonly lineCount: number;
  readonly isBinary: boolean;
  readonly isDirty: boolean;
  readonly saving: boolean;
  readonly conflict: string | null;
  readonly previewKind: RichPreviewKind | null;
  readonly viewMode: FileViewerMode;
  readonly canSave: boolean;
  readonly canCopy: boolean;
  readonly onChangeMode: (mode: FileViewerMode) => void;
  readonly onSave: () => void;
  readonly onRevert: () => void;
  readonly onReload: () => void;
  readonly onCopy: () => void;
}

function segmentClass(active: boolean): string {
  if (active) return "bg-card text-foreground shadow-2xs";
  return "text-muted-foreground hover:text-foreground";
}

function PreviewSourceToggle({
  viewMode,
  isBinary,
  onChangeMode,
}: {
  readonly viewMode: FileViewerMode;
  readonly isBinary: boolean;
  readonly onChangeMode: (mode: FileViewerMode) => void;
}) {
  const { t } = useI18n();
  return (
    <fieldset
      aria-label={t("files.viewModeAria")}
      className="m-0 inline-flex items-center rounded-md border border-border bg-secondary/70 p-0.5 text-[10.5px]"
    >
      <button
        type="button"
        data-testid="solir-file-mode-preview"
        aria-pressed={viewMode === "preview"}
        onClick={() => onChangeMode("preview")}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors",
          segmentClass(viewMode === "preview")
        )}
      >
        <Eye className="size-3" />
        <span>{t("files.modePreview")}</span>
      </button>
      {!isBinary && (
        <button
          type="button"
          data-testid="solir-file-mode-source"
          aria-pressed={viewMode === "source"}
          onClick={() => onChangeMode("source")}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors",
            segmentClass(viewMode === "source")
          )}
        >
          <Code2 className="size-3" />
          <span>{t("files.modeSource")}</span>
        </button>
      )}
    </fieldset>
  );
}

function FileSaveButton({
  canSave,
  isDirty,
  saving,
  onSave,
}: {
  readonly canSave: boolean;
  readonly isDirty: boolean;
  readonly saving: boolean;
  readonly onSave: () => void;
}) {
  const { t } = useI18n();
  if (!canSave) return null;
  return (
    <Button
      type="button"
      size="sm"
      disabled={!isDirty || saving}
      data-testid="solir-file-save-btn"
      onClick={onSave}
      className="h-6 gap-1 px-2 text-[11px]"
    >
      {saving && <Loader2 className="size-3 animate-spin" />}
      {!saving && <Save className="size-3" />}
      <span>{t("files.save")}</span>
    </Button>
  );
}

function FileSaveControls(props: WorkbenchFileHeaderProps) {
  const { t } = useI18n();
  return (
    <div className="flex shrink-0 items-center gap-1">
      {props.previewKind && (
        <PreviewSourceToggle
          viewMode={props.viewMode}
          isBinary={props.isBinary}
          onChangeMode={props.onChangeMode}
        />
      )}
      {props.lineCount > 0 && props.viewMode === "source" && (
        <span className="font-mono text-[10px] text-muted-foreground">
          {t("files.linesCount", { count: props.lineCount })}
        </span>
      )}
      {props.isDirty && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="solir-file-revert-btn"
          onClick={props.onRevert}
          className="h-6 gap-1 px-1.5 text-[11px]"
        >
          <RotateCcw className="size-3" />
          <span>{t("files.revert")}</span>
        </Button>
      )}
      <FileSaveButton
        canSave={props.canSave}
        isDirty={props.isDirty}
        saving={props.saving}
        onSave={props.onSave}
      />
      {props.canCopy && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("files.copyAria")}
          title={t("files.copyAria")}
          onClick={props.onCopy}
          className="size-6"
        >
          <Copy className="size-3" />
        </Button>
      )}
      <OpenInHostMenu
        targetPath={props.hostTargetPath ?? props.filePath}
        compact
        testId="solir-file-open-in-host-btn"
      />
    </div>
  );
}

function FileConflictBanner({
  conflict,
  onReload,
}: {
  readonly conflict: string;
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      data-testid="solir-file-conflict-banner"
      className="flex flex-wrap items-center justify-between gap-2 border-t border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
        <AlertTriangle className="size-3.5 shrink-0" />
        <span className="truncate">{t("files.conflictMessage", { detail: conflict })}</span>
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="solir-file-reload-btn"
        onClick={onReload}
        className="h-6 shrink-0 px-2 text-[11px]"
      >
        {t("files.reload")}
      </Button>
    </div>
  );
}

export function WorkbenchFileHeader(props: WorkbenchFileHeaderProps) {
  const { t } = useI18n();
  return (
    <div className="shrink-0 border-b border-border bg-secondary/50">
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-mono font-medium text-foreground">
            {props.filePath}
          </span>
          {props.isDirty && (
            <Badge variant="warn" data-testid="solir-file-dirty-badge" className="shrink-0">
              {t("files.unsavedBadge")}
            </Badge>
          )}
        </div>
        <FileSaveControls {...props} />
      </div>
      {props.conflict && <FileConflictBanner conflict={props.conflict} onReload={props.onReload} />}
    </div>
  );
}
