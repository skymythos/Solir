import { Maximize2, WrapText } from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type { DiagramFenceKind } from "../lib/markdownParser";
import { cn } from "../lib/utils";
import {
  MermaidSvgCanvas,
  useMermaidSvg,
  type DiagramRenderStatus,
} from "../primitives/MermaidDiagram";
import { SvgDiagramCanvas, useSvgDataUri } from "../primitives/SvgDiagram";
import { CopyButton } from "./CopyButton";
import { DiagramZoomDialog } from "./DiagramZoomDialog";
import { TooltipIconButton } from "./ui/tooltip";

const HighlightedCodeBody = lazy(() => import("../primitives/CodeTokens"));

type ViewMode = "diagram" | "source";

const SEGMENT_BUTTON_CLASSES: Readonly<Record<"active" | "idle", string>> = {
  active: "bg-card text-foreground shadow-2xs",
  idle: "text-muted-foreground hover:text-foreground",
};

function resolveSegmentTone(active: boolean): string {
  if (active) return SEGMENT_BUTTON_CLASSES.active;
  return SEGMENT_BUTTON_CLASSES.idle;
}

function resolveDisplayLang(lang: string, fallback: string): string {
  const trimmed = lang.trim();
  if (trimmed) return trimmed;
  return fallback;
}

interface DiagramCardShellProps {
  readonly kind: DiagramFenceKind;
  readonly displayLang: string;
  readonly code: string;
  readonly sourceLabel: string;
  readonly fallbackTestId?: string;
  readonly status: DiagramRenderStatus;
  readonly diagramBody: ReactNode;
  readonly renderScaled: (scale: number) => ReactNode;
}

function DiagramModeTabs({
  mode,
  onSelect,
}: {
  readonly mode: ViewMode;
  readonly onSelect: (next: ViewMode) => void;
}) {
  const { t } = useI18n();
  const isDiagram = mode === "diagram";
  const isSource = mode === "source";
  return (
    <div className="inline-flex items-center rounded-lg bg-foreground/[0.06] p-0.5 text-[11px]">
      <button
        type="button"
        aria-pressed={isDiagram}
        onClick={() => onSelect("diagram")}
        className={cn(
          "cursor-pointer rounded-md px-2 py-0.5 font-sans font-medium transition-colors",
          resolveSegmentTone(isDiagram)
        )}
      >
        {t("preview.diagramTab")}
      </button>
      <button
        type="button"
        aria-pressed={isSource}
        onClick={() => onSelect("source")}
        className={cn(
          "cursor-pointer rounded-md px-2 py-0.5 font-sans font-medium transition-colors",
          resolveSegmentTone(isSource)
        )}
      >
        {t("preview.sourceTab")}
      </button>
    </div>
  );
}

function DiagramCardShell({
  kind,
  displayLang,
  code,
  sourceLabel,
  fallbackTestId,
  status,
  diagramBody,
  renderScaled,
}: DiagramCardShellProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<ViewMode>("diagram");
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const canShowDiagram = status === "ready";
  const showingDiagram = canShowDiagram && mode === "diagram";

  return (
    <div
      data-testid="solir-diagram-card"
      data-diagram-kind={kind}
      className="my-2.5 w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border/80 bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-secondary/45 py-1 pl-3.5 pr-2 text-xs text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono text-[11.5px]">{displayLang}</span>
          {status === "invalid" && (
            <span
              data-testid="solir-diagram-fallback-badge"
              className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground"
            >
              {t("preview.diagramSyntaxFallback")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {canShowDiagram && <DiagramModeTabs mode={mode} onSelect={setMode} />}
          {showingDiagram && (
            <TooltipIconButton label={t("preview.diagramExpand")} onClick={() => setExpanded(true)}>
              <Maximize2 />
            </TooltipIconButton>
          )}
          {!showingDiagram && (
            <TooltipIconButton
              label={t("stream.wrapCode")}
              aria-pressed={wrap}
              onClick={() => setWrap(!wrap)}
              className="aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground"
            >
              <WrapText />
            </TooltipIconButton>
          )}
          <CopyButton content={code} />
        </div>
      </div>

      {showingDiagram && <div className="bg-card px-4 py-4">{diagramBody}</div>}

      {!showingDiagram && (
        <pre
          aria-label={sourceLabel}
          data-testid={fallbackTestId}
          data-wrap={wrap}
          className="data-[wrap=true]:whitespace-pre-wrap data-[wrap=true]:[overflow-wrap:anywhere] solir-thin-scroll w-full max-w-full overflow-x-auto bg-foreground/[0.025] px-3.5 py-3 font-mono text-[13px] leading-[1.6] text-foreground"
        >
          <Suspense fallback={<code>{code}</code>}>
            <HighlightedCodeBody lang={displayLang} code={code} />
          </Suspense>
        </pre>
      )}

      {canShowDiagram && (
        <DiagramZoomDialog
          open={expanded}
          onOpenChange={setExpanded}
          displayLang={displayLang}
          sourceLabel={sourceLabel}
          code={code}
          renderScaled={renderScaled}
        />
      )}
    </div>
  );
}

function MermaidDiagramCard({ lang, code }: { readonly lang: string; readonly code: string }) {
  const { t } = useI18n();
  const { status, svg } = useMermaidSvg(code);
  const displayLang = resolveDisplayLang(lang, "mermaid");
  let fallbackTestId: string | undefined;
  if (status !== "ready") fallbackTestId = "solir-mermaid-fallback";

  return (
    <DiagramCardShell
      kind="mermaid"
      displayLang={displayLang}
      code={code}
      sourceLabel={t("preview.mermaidSourceLabel")}
      fallbackTestId={fallbackTestId}
      status={status}
      diagramBody={svg && <MermaidSvgCanvas svg={svg} />}
      renderScaled={(scale) => svg && <MermaidSvgCanvas svg={svg} scale={scale} />}
    />
  );
}

function SvgDiagramCard({ lang, code }: { readonly lang: string; readonly code: string }) {
  const { t } = useI18n();
  const { status, dataUri } = useSvgDataUri(code);
  const displayLang = resolveDisplayLang(lang, "svg");
  const svgAlt = t("preview.svgAlt");

  return (
    <DiagramCardShell
      kind="svg"
      displayLang={displayLang}
      code={code}
      sourceLabel={svgAlt}
      status={status}
      diagramBody={dataUri && <SvgDiagramCanvas dataUri={dataUri} alt={svgAlt} />}
      renderScaled={(scale) =>
        dataUri && <SvgDiagramCanvas dataUri={dataUri} alt={svgAlt} scale={scale} />
      }
    />
  );
}

export function MarkdownDiagramCard({
  kind,
  lang,
  code,
}: {
  readonly kind: DiagramFenceKind;
  readonly lang: string;
  readonly code: string;
}) {
  if (kind === "svg") return <SvgDiagramCard lang={lang} code={code} />;
  return <MermaidDiagramCard lang={lang} code={code} />;
}
