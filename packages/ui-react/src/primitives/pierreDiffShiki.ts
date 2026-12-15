import { useEffect, useState } from "react";
import type { HighlighterCore, LanguageRegistration, ThemeRegistrationAny } from "shiki/core";
import { stripDiffPrefix, type ParsedDiffLine } from "./pierreDiffParse";

export interface ShikiSpan {
  readonly content: string;
  readonly color?: string;
}

const EMPTY_TOKEN_MAP: ReadonlyMap<string, readonly ShikiSpan[]> = new Map();

type LangLoader = () => Promise<{ default: LanguageRegistration | LanguageRegistration[] }>;

const SHIKI_LANG_LOADERS: Readonly<Record<string, LangLoader>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  ts: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  js: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  rs: () => import("shiki/langs/rust.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  py: () => import("shiki/langs/python.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  sh: () => import("shiki/langs/bash.mjs"),
  shellscript: () => import("shiki/langs/bash.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  yml: () => import("shiki/langs/yaml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  md: () => import("shiki/langs/markdown.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
};

let sharedHighlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();

async function getSlimHighlighter(): Promise<HighlighterCore> {
  if (sharedHighlighterPromise) return sharedHighlighterPromise;
  sharedHighlighterPromise = Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light.mjs"),
    import("shiki/themes/github-dark.mjs"),
  ]).then(([core, engine, lightTheme, darkTheme]) =>
    core.createHighlighterCore({
      themes: [
        lightTheme.default as ThemeRegistrationAny,
        darkTheme.default as ThemeRegistrationAny,
      ],
      langs: [],
      engine: engine.createJavaScriptRegexEngine(),
    })
  );
  return sharedHighlighterPromise;
}

async function ensureLangLoaded(highlighter: HighlighterCore, lang: string): Promise<boolean> {
  if (loadedLangs.has(lang)) return true;
  const loader = SHIKI_LANG_LOADERS[lang];
  if (!loader) return false;
  const mod = await loader();
  await highlighter.loadLanguage(mod.default);
  loadedLangs.add(lang);
  return true;
}

function resolveShikiThemeName(): "github-dark" | "github-light" {
  if (typeof document === "undefined") return "github-light";
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "dark") return "github-dark";
  if (explicit === "light") return "github-light";
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "github-dark";
  }
  return "github-light";
}

function buildTokenMap(
  ids: readonly string[],
  tokenRows: ReadonlyArray<ReadonlyArray<{ content: string; color?: string }>>
): Map<string, readonly ShikiSpan[]> {
  const next = new Map<string, readonly ShikiSpan[]>();
  for (let idx = 0; idx < ids.length; idx += 1) {
    const lineId = ids[idx];
    const tokens = tokenRows[idx];
    if (!lineId || !tokens) continue;
    next.set(
      lineId,
      tokens.map((tok) => ({ content: tok.content, color: tok.color }))
    );
  }
  return next;
}

export function useShikiLineTokens(
  filePath: string,
  lines: readonly ParsedDiffLine[]
): ReadonlyMap<string, readonly ShikiSpan[]> {
  const codeLines = lines.filter((l) => l.kind === "add" || l.kind === "del" || l.kind === "ctx");
  const source = codeLines.map((l) => stripDiffPrefix(l).code).join("\n");
  const cacheKey = `${filePath}\0${source}`;
  const [cached, setCached] = useState<{
    readonly key: string;
    readonly map: ReadonlyMap<string, readonly ShikiSpan[]>;
  }>({ key: "", map: EMPTY_TOKEN_MAP });

  useEffect(() => {
    if (codeLines.length === 0 || codeLines.length > 600) return;
    let cancelled = false;
    const ids = codeLines.map((l) => l.id);

    void Promise.all([import("@pierre/diffs"), getSlimHighlighter()])
      .then(async ([pierre, highlighter]) => {
        if (cancelled) return;
        const lang = pierre.getFiletypeFromFileName(filePath);
        if (!lang || lang === "text") return;
        const supported = await ensureLangLoaded(highlighter, lang);
        if (!supported || cancelled) return;
        const theme = resolveShikiThemeName();
        const result = highlighter.codeToTokens(source, { lang, theme });
        if (cancelled) return;
        setCached({ key: cacheKey, map: buildTokenMap(ids, result.tokens) });
      })
      .catch(() => {
        if (!cancelled) setCached({ key: cacheKey, map: EMPTY_TOKEN_MAP });
      });

    return () => {
      cancelled = true;
    };
  }, [cacheKey, codeLines, filePath, source]);

  if (cached.key !== cacheKey) return EMPTY_TOKEN_MAP;
  return cached.map;
}
