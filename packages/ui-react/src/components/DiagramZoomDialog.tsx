import { Minus, Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { CopyButton } from "./CopyButton";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { TooltipIconButton } from "./ui/tooltip";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5] as const;
const DEFAULT_ZOOM_INDEX = 2;

export interface DiagramZoomDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly displayLang: string;
  readonly sourceLabel: string;
  readonly code: string;
  readonly renderScaled: (scale: number) => ReactNode;
}

export function DiagramZoomDialog({
  open,
  onOpenChange,
  displayLang,
  sourceLabel,
  code,
  renderScaled,
}: DiagramZoomDialogProps) {
  const { t } = useI18n();
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM_INDEX);
  const scale = ZOOM_STEPS[zoomIndex] ?? 1;
  const zoomPercent = `${Math.round(scale * 100)}%`;

  const handleClose = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen) setZoomIndex(DEFAULT_ZOOM_INDEX);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        showClose={false}
        className="w-[calc(100%-3rem)] max-w-5xl gap-0 overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-secondary/45 px-4 py-2">
          <DialogTitle className="font-mono text-xs font-medium text-foreground">
            {displayLang}
          </DialogTitle>
          <DialogDescription className="sr-only">{sourceLabel}</DialogDescription>
          <div className="flex items-center gap-1">
            <TooltipIconButton
              label={t("preview.diagramZoomOut")}
              disabled={zoomIndex <= 0}
              onClick={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
            >
              <Minus />
            </TooltipIconButton>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t("preview.diagramZoomReset")}
              title={t("preview.diagramZoomReset")}
              onClick={() => setZoomIndex(DEFAULT_ZOOM_INDEX)}
              className="h-6 min-w-12 px-1.5 font-mono text-[11px] tabular-nums"
            >
              {zoomPercent}
            </Button>
            <TooltipIconButton
              label={t("preview.diagramZoomIn")}
              disabled={zoomIndex >= ZOOM_STEPS.length - 1}
              onClick={() => setZoomIndex((idx) => Math.min(ZOOM_STEPS.length - 1, idx + 1))}
            >
              <Plus />
            </TooltipIconButton>
            <CopyButton content={code} />
            <TooltipIconButton label={t("common.close")} onClick={() => handleClose(false)}>
              <X />
            </TooltipIconButton>
          </div>
        </div>
        <div
          data-testid="solir-diagram-zoom-stage"
          className="solir-thin-scroll flex max-h-[78vh] min-h-[240px] w-full items-center justify-center overflow-auto bg-background/55 p-6"
        >
          {renderScaled(scale)}
        </div>
      </DialogContent>
    </Dialog>
  );
}
