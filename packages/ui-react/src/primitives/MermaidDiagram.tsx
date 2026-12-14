import { useCallback, useEffect, useId, useState } from "react";
import { useI18n } from "../i18n";

export interface MermaidDiagramProps {
  readonly code: string;
}

interface RenderRecord {
  readonly code: string;
  readonly svg: string | null;
}

function resolveMermaidTheme(): "dark" | "default" {
  if (typeof document === "undefined") return "default";
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "dark") return "dark";
  if (explicit === "light") return "default";
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "default";
}

function canRenderSvgInHost(): boolean {
  if (typeof document === "undefined" || typeof SVGElement === "undefined") return false;
  return typeof (SVGElement.prototype as { getBBox?: unknown }).getBBox === "function";
}

function mountSanitizedSvg(host: HTMLDivElement, svgMarkup: string) {
  if (typeof DOMParser === "undefined") return;
  const parsed = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  const root = parsed.documentElement;
  if (!root || root.nodeName.toLowerCase() !== "svg") return;
  host.replaceChildren(document.importNode(root, true));
}

export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const { t } = useI18n();
  const rawId = useId();
  const [rendered, setRendered] = useState<RenderRecord>({ code: "", svg: null });
  const canRender = canRenderSvgInHost();

  useEffect(() => {
    if (!canRender) return;
    let cancelled = false;
    const diagramId = `solir-mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    void import("mermaid")
      .then(async (mod) => {
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: resolveMermaidTheme(),
        });
        const result = await mermaid.render(diagramId, code);
        if (cancelled) return;
        setRendered({ code, svg: result.svg });
      })
      .catch(() => {
        if (!cancelled) setRendered({ code, svg: null });
      });

    return () => {
      cancelled = true;
    };
  }, [canRender, code, rawId]);

  let activeSvg: string | null = null;
  if (canRender && rendered.code === code) activeSvg = rendered.svg;

  const svgRef = useCallback(
    (host: HTMLDivElement | null) => {
      if (host && activeSvg) mountSanitizedSvg(host, activeSvg);
    },
    [activeSvg]
  );

  if (!activeSvg) {
    return (
      <div
        data-testid="solir-mermaid-fallback"
        className="my-2 overflow-hidden rounded-xl border border-border bg-secondary/60"
      >
        <div className="flex items-center justify-between border-b border-border/70 px-3 py-1 text-[10.5px] font-medium text-muted-foreground">
          <span>{t("preview.mermaidSourceLabel")}</span>
        </div>
        <pre className="solir-thin-scroll m-0 overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-foreground/90">
          {code}
        </pre>
      </div>
    );
  }

  return (
    <div
      ref={svgRef}
      data-testid="solir-mermaid-diagram"
      className="solir-thin-scroll my-2 flex justify-center overflow-x-auto rounded-xl border border-border bg-card p-3"
    />
  );
}
