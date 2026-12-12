import type {
  AppshotCaptureItem,
  AppshotModeName,
  DictationDictionaryEntry,
  UnifiedAnnotationItem,
  UnifiedAnnotationSourceName,
} from "@solir/protocol";

const MAX_AX_TREE_CHARS = 8000;

const ANNOTATION_SOURCE_LABELS: Readonly<Record<UnifiedAnnotationSourceName, string>> = {
  markdown: "Markdown",
  pdf: "PDF",
  diff: "Diff",
  browser: "Browser",
};

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePhraseKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function buildDictationLookup(dictionary: readonly DictationDictionaryEntry[]): {
  readonly lookup: ReadonlyMap<string, string>;
  readonly patterns: readonly string[];
} {
  const lookup = new Map<string, string>();
  const entries: { readonly key: string; readonly pattern: string }[] = [];
  for (const entry of dictionary) {
    const key = normalizePhraseKey(entry.spoken);
    const replacement = entry.replacement.trim();
    if (!key || !replacement || lookup.has(key)) continue;
    lookup.set(key, replacement);
    entries.push({ key, pattern: escapeRegExp(key).replace(/ /g, "\\s+") });
  }
  const ordered = entries.toSorted((a, b) => b.key.length - a.key.length);
  return { lookup, patterns: ordered.map((e) => e.pattern) };
}

export function applyDictationDictionary(
  transcript: string,
  dictionary: readonly DictationDictionaryEntry[]
): string {
  const trimmed = transcript.trim();
  if (!trimmed || dictionary.length === 0) return trimmed;
  const { lookup, patterns } = buildDictationLookup(dictionary);
  if (patterns.length === 0) return trimmed;
  const regex = new RegExp(`(?<![A-Za-z0-9_])(?:${patterns.join("|")})(?![A-Za-z0-9_])`, "gi");
  return trimmed.replace(regex, (matched) => lookup.get(normalizePhraseKey(matched)) ?? matched);
}

function formatSingleUnifiedAnnotation(item: UnifiedAnnotationItem, index: number): string {
  const label = ANNOTATION_SOURCE_LABELS[item.source];
  let target = item.targetPath;
  if (item.location) {
    target = `${item.targetPath} (${item.location})`;
  }
  const lines = [`${index + 1}. [${label}] \`${target}\``];
  if (item.excerpt) {
    lines.push(`   > ${item.excerpt}`);
  }
  lines.push(`   ${item.comment}`);
  return lines.join("\n");
}

export function formatUnifiedAnnotationsPrompt(items: readonly UnifiedAnnotationItem[]): string {
  const header = `Unified Cursor Annotations (${items.length}):`;
  const body = items.map(formatSingleUnifiedAnnotation).join("\n\n");
  return `${header}\n\n${body}`;
}

export function formatAppshotDraftSeed(
  capture: AppshotCaptureItem,
  activeMode: AppshotModeName
): string {
  const lines: string[] = [
    `[Appshot: ${capture.appName} — ${capture.windowTitle}]`,
    `Mode: ${activeMode}`,
  ];
  const includeScreenshot = activeMode === "screenshot" || activeMode === "both";
  const includeAxTree = activeMode === "ax_tree" || activeMode === "both";
  if (includeScreenshot && capture.screenshotDataUrl) {
    lines.push(`Screenshot: appshot://${capture.id}`);
  }
  if (includeAxTree && capture.axTreeText) {
    const trimmedTree = capture.axTreeText.trim().slice(0, MAX_AX_TREE_CHARS);
    if (trimmedTree) {
      lines.push("Accessibility Tree:", "```text", trimmedTree, "```");
    }
  }
  return lines.join("\n");
}

export function appendComposerDraftSeed(
  existing: string,
  addition: string,
  separator: string
): string {
  const prev = existing.trim();
  if (!prev) return addition;
  return `${prev}${separator}${addition}`;
}
