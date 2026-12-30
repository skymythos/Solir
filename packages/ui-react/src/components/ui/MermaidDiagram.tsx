import { useCallback, useSyncExternalStore } from "react";
import { cn } from "../../lib/utils";
import { SOLIR_MERMAID_THEMES, type MermaidColorScheme } from "../../lib/mermaidTheme";

export type DiagramRenderStatus = "loading" | "ready" | "unsupported" | "invalid";

type CachedMermaid =
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "invalid" };

const MAX_MERMAID_CACHE = 64;
const UNSAFE_MERMAID_SELECTOR = "script, iframe, object, embed";
const mermaidCache = new Map<string, CachedMermaid>();
const mermaidCacheListeners = new Set<() => void>();
let renderChain: Promise<void> = Promise.resolve();
let renderSeq = 0;

function resolveColorScheme(): MermaidColorScheme {
  if (typeof document === "undefined") return "light";
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "dark") return "dark";
  if (explicit === "light") return "light";
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function subscribeColorScheme(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener?.("change", onStoreChange);
  return () => {
    observer.disconnect();
    media?.removeEventListener?.("change", onStoreChange);
  };
}

function getServerColorScheme(): MermaidColorScheme {
  return "light";
}

function canRenderSvgInHost(): boolean {
  if (typeof document === "undefined" || typeof document.createElementNS !== "function") {
    return false;
  }
  const probe = document.createElementNS("http://www.w3.org/2000/svg", "svg") as unknown as {
    getBBox?: unknown;
  };
  return typeof probe.getBBox === "function";
}

function peekMermaidCache(key: string): CachedMermaid | undefined {
  return mermaidCache.get(key);
}

function subscribeMermaidCache(onStoreChange: () => void): () => void {
  mermaidCacheListeners.add(onStoreChange);
  return () => {
    mermaidCacheListeners.delete(onStoreChange);
  };
}

function getServerMermaidCache(): CachedMermaid | undefined {
  return undefined;
}

function writeMermaidCache(key: string, entry: CachedMermaid) {
  if (mermaidCache.has(key)) mermaidCache.delete(key);
  mermaidCache.set(key, entry);
  if (mermaidCache.size > MAX_MERMAID_CACHE) {
    const oldest = mermaidCache.keys().next().value;
    if (oldest !== undefined) mermaidCache.delete(oldest);
  }
  for (const notify of mermaidCacheListeners) notify();
}

function removeScratchNodes(diagramId: string) {
  if (typeof document === "undefined") return;
  document.getElementById(diagramId)?.remove();
  document.getElementById(`d${diagramId}`)?.remove();
}

async function executeMermaidRender(
  code: string,
  scheme: MermaidColorScheme
): Promise<CachedMermaid> {
  renderSeq += 1;
  const diagramId = `solir-mermaid-${renderSeq}`;
  try {
    const mod = await import("mermaid");
    const mermaid = mod.default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "base",
      themeVariables: SOLIR_MERMAID_THEMES[scheme],
    });
    const valid = await mermaid.parse(code, { suppressErrors: true });
    if (!valid) return { status: "invalid" };
    const result = await mermaid.render(diagramId, code);
    if (!result.svg.trim()) return { status: "invalid" };
    return { status: "ready", svg: result.svg };
  } catch {
    return { status: "invalid" };
  } finally {
    removeScratchNodes(diagramId);
  }
}

function enqueueMermaidRender(
  key: string,
  code: string,
  scheme: MermaidColorScheme
): Promise<CachedMermaid> {
  const hit = peekMermaidCache(key);
  if (hit) return Promise.resolve(hit);
  const task = renderChain.then(async () => {
    const cached = peekMermaidCache(key);
    if (cached) return cached;
    const outcome = await executeMermaidRender(code, scheme);
    writeMermaidCache(key, outcome);
    return outcome;
  });
  renderChain = task.then(
    () => undefined,
    () => undefined
  );
  return task;
}

function scrubRenderedElement(el: Element) {
  for (const attr of Array.from(el.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith("on")) {
      el.removeAttribute(attr.name);
      continue;
    }
    if ((lower === "href" || lower === "xlink:href") && /^\s*javascript:/i.test(attr.value)) {
      el.removeAttribute(attr.name);
    }
  }
}

function parseSvgRoot(svgMarkup: string): Element | null {
  const xmlParsed = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  const xmlRoot = xmlParsed.documentElement;
  if (!xmlParsed.querySelector("parsererror") && xmlRoot?.nodeName.toLowerCase() === "svg") {
    return xmlRoot;
  }
  const htmlParsed = new DOMParser().parseFromString(svgMarkup, "text/html");
  const htmlSvg = htmlParsed.body?.querySelector("svg");
  if (htmlSvg && htmlSvg.nodeName.toLowerCase() === "svg") return htmlSvg;
  return null;
}

function mountSanitizedSvg(host: HTMLDivElement, svgMarkup: string) {
  if (typeof DOMParser === "undefined") return;
  const root = parseSvgRoot(svgMarkup);
  if (!root) return;
  for (const unsafe of Array.from(root.querySelectorAll(UNSAFE_MERMAID_SELECTOR))) {
    unsafe.remove();
  }
  scrubRenderedElement(root);
  for (const node of Array.from(root.querySelectorAll("*"))) {
    scrubRenderedElement(node);
  }
  const imported = document.importNode(root, true);
  if (imported instanceof SVGElement) {
    imported.style.height = "auto";
  }
  host.replaceChildren(imported);
}

export function useMermaidSvg(code: string): {
  readonly status: DiagramRenderStatus;
  readonly svg: string | null;
} {
  const scheme = useSyncExternalStore(
    subscribeColorScheme,
    resolveColorScheme,
    getServerColorScheme
  );
  const trimmed = code.trim();
  const canRender = canRenderSvgInHost();
  const cacheKey = `${scheme}\0${trimmed}`;
  const getSnapshot = useCallback(() => peekMermaidCache(cacheKey), [cacheKey]);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const unsubscribe = subscribeMermaidCache(onStoreChange);
      if (canRender && trimmed && !peekMermaidCache(cacheKey)) {
        void enqueueMermaidRender(cacheKey, trimmed, scheme);
      }
      return unsubscribe;
    },
    [cacheKey, canRender, scheme, trimmed]
  );
  const cached = useSyncExternalStore(subscribe, getSnapshot, getServerMermaidCache);

  if (!trimmed) return { status: "invalid", svg: null };
  if (!canRender) return { status: "unsupported", svg: null };
  if (!cached) return { status: "loading", svg: null };
  if (cached.status === "invalid") return { status: "invalid", svg: null };
  return { status: "ready", svg: cached.svg };
}

export function MermaidSvgCanvas({
  svg,
  scale = 1,
  className,
}: {
  readonly svg: string;
  readonly scale?: number;
  readonly className?: string;
}) {
  const svgRef = useCallback(
    (host: HTMLDivElement | null) => {
      if (host) mountSanitizedSvg(host, svg);
    },
    [svg]
  );

  return (
    <div
      data-testid="solir-mermaid-diagram"
      className={cn("solir-thin-scroll flex w-full justify-center overflow-x-auto", className)}
    >
      <div ref={svgRef} style={{ zoom: scale }} className="flex w-full justify-center" />
    </div>
  );
}
