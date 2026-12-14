import type { PluginPanelItem, StreamBlock } from "@solir/protocol";
import { isPlainRecord, parseA2uiNDJSON, reduceA2uiMessages } from "@solir/stave";

export type ClassifiedPluginSurface =
  | { readonly kind: "none" }
  | { readonly kind: "a2ui"; readonly raw: string }
  | { readonly kind: "descriptor"; readonly tags: readonly string[] };

const MAX_OUTPUT_CHARS = 2000;
const DESCRIPTOR_LIST_KEYS = ["metrics", "checks", "views", "items"] as const;

export function truncatePluginOutput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= MAX_OUTPUT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_OUTPUT_CHARS)}...`;
}

function collectStringList(raw: unknown, out: string[]): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
  }
}

function extractDescriptorTags(obj: Record<string, unknown>): readonly string[] {
  const out: string[] = [];
  for (const key of DESCRIPTOR_LIST_KEYS) {
    collectStringList(obj[key], out);
  }
  return out;
}

function tryParseA2uiSurface(raw: string): boolean {
  try {
    const messages = parseA2uiNDJSON(raw);
    const snapshot = reduceA2uiMessages(null, messages);
    return Boolean(snapshot && !snapshot.deleted && snapshot.componentsById.root);
  } catch {
    return false;
  }
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed)) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function classifyPluginSurface(raw: string | undefined): ClassifiedPluginSurface {
  if (!raw || !raw.trim()) return { kind: "none" };
  if (tryParseA2uiSurface(raw)) return { kind: "a2ui", raw };
  const obj = tryParseJsonObject(raw);
  if (!obj) return { kind: "a2ui", raw };
  const tags = extractDescriptorTags(obj);
  if (tags.length > 0) return { kind: "descriptor", tags };
  return { kind: "none" };
}

export function buildPluginSurfaceBlock(
  pluginId: string,
  panel: PluginPanelItem,
  surfaceJson: string
): StreamBlock {
  return {
    id: `plugin:${pluginId}:${panel.id}`,
    sessionId: `plugin:${pluginId}`,
    role: "assistant",
    kind: "a2ui",
    title: panel.title,
    content: surfaceJson,
    createdAt: "",
  };
}
