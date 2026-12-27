import type { StreamBlock, StreamBlockKind } from "@solir/protocol";

export const timelineExcerptLength = 160;
const timelineTitleLength = 110;
const timelineLabelLength = 88;
const focalDistance = 0.5;
const cardInset = 8;

export const TIMELINE_TICK_PITCH_PX = 10;
const FISHEYE_RADIUS_STEPS = 3.5;
const TICK_MIN_WIDTH_PX = 6;
const TICK_ACTIVE_IDLE_WIDTH_PX = 14;
const TICK_BOOKMARK_IDLE_WIDTH_PX = 10;
const TICK_MAX_WIDTH_PX = 26;

export interface TimelineTurnItem {
  readonly id: string;
  readonly anchorBlockId: string;
  readonly previewBlockId: string | null;
  readonly index: number;
  readonly promptTitle: string;
  readonly subtitle: string | null;
  readonly previewFallback: string | null;
  readonly createdAt: string;
}

interface FisheyeTickStyle {
  readonly widthPx: number;
  readonly opacity: number;
  readonly isFocal: boolean;
}

const SUBTITLE_PRIORITY: Readonly<Record<StreamBlockKind, number>> = {
  artifact: 5,
  diff: 4,
  a2ui: 3,
  tool_call: 2,
  thinking: 1,
  text: 0,
  approval: 0,
  notice: 0,
};

function extractBasename(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] ?? filePath;
}

export function stripInlineMarkdown(raw: string, maxChars: number): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}

function isUserTurnStart(block: StreamBlock): boolean {
  return block.role === "user" && block.kind === "text";
}

function extractPromptTitle(block: StreamBlock): string {
  if (!isUserTurnStart(block) && block.title) {
    const title = stripInlineMarkdown(block.title, timelineTitleLength);
    if (title) return title;
  }
  const cleaned = stripInlineMarkdown(block.content, timelineTitleLength);
  if (cleaned) return cleaned;
  if (block.title) {
    const title = stripInlineMarkdown(block.title, timelineTitleLength);
    if (title) return title;
  }
  const firstAttachment = block.meta?.attachments?.[0];
  if (firstAttachment) {
    return extractBasename(firstAttachment);
  }
  return "";
}

const SUBTITLE_EXTRACTORS: Partial<Record<StreamBlockKind, (block: StreamBlock) => string | null>> =
  {
    artifact: (block) => {
      if (block.title) return block.title;
      if (block.meta?.filePath) return extractBasename(block.meta.filePath);
      return null;
    },
    diff: (block) => {
      if (block.meta?.filePath) return extractBasename(block.meta.filePath);
      if (block.title) return block.title;
      return null;
    },
    a2ui: (block) => block.title ?? null,
    tool_call: (block) => block.title ?? block.meta?.command ?? null,
    thinking: (block) => block.title ?? null,
  };

function resolveTurnSubtitle(group: readonly StreamBlock[]): string | null {
  let bestPriority = 0;
  let bestLabel: string | null = null;
  for (const block of group) {
    const priority = SUBTITLE_PRIORITY[block.kind];
    if (priority < bestPriority || priority === 0) continue;
    const extractor = SUBTITLE_EXTRACTORS[block.kind];
    if (!extractor) continue;
    const raw = extractor(block);
    if (!raw) continue;
    const label = stripInlineMarkdown(raw, timelineLabelLength);
    if (!label) continue;
    bestPriority = priority;
    bestLabel = label;
  }
  return bestLabel;
}

function toPreviewFallback(content: string): string | null {
  const text = stripInlineMarkdown(content, timelineExcerptLength);
  if (text) return text;
  return null;
}

function resolveTurnPreview(group: readonly StreamBlock[]): {
  readonly previewBlockId: string | null;
  readonly previewFallback: string | null;
} {
  for (let i = group.length - 1; i >= 0; i -= 1) {
    const block = group[i];
    if (!block) continue;
    if (block.role === "assistant" && block.kind === "text") {
      return { previewBlockId: block.id, previewFallback: toPreviewFallback(block.content) };
    }
  }
  for (let i = group.length - 1; i >= 0; i -= 1) {
    const block = group[i];
    if (!block) continue;
    if (block.kind === "notice" && block.content.trim()) {
      return {
        previewBlockId: null,
        previewFallback: stripInlineMarkdown(block.content, timelineExcerptLength),
      };
    }
  }
  return { previewBlockId: null, previewFallback: null };
}

type TurnBlockGroup = {
  readonly first: StreamBlock;
  readonly items: StreamBlock[];
};

function buildTurnFromGroup(group: TurnBlockGroup, index: number): TimelineTurnItem {
  const preview = resolveTurnPreview(group.items);
  return {
    id: group.first.id,
    anchorBlockId: group.first.id,
    previewBlockId: preview.previewBlockId,
    index,
    promptTitle: extractPromptTitle(group.first),
    subtitle: resolveTurnSubtitle(group.items),
    previewFallback: preview.previewFallback,
    createdAt: group.first.createdAt,
  };
}

export function buildConversationTurns(
  blockIds: readonly string[],
  blocksById: Readonly<Record<string, StreamBlock>>
): readonly TimelineTurnItem[] {
  const groups: TurnBlockGroup[] = [];
  for (const id of blockIds) {
    const block = blocksById[id];
    if (!block) continue;
    const currentGroup = groups[groups.length - 1];
    if (!currentGroup || isUserTurnStart(block)) {
      groups.push({ first: block, items: [block] });
      continue;
    }
    currentGroup.items.push(block);
  }
  return groups.map((group, idx) => buildTurnFromGroup(group, idx));
}

function computeIdleTickStyle(isCurrent: boolean, isBookmarked: boolean): FisheyeTickStyle {
  if (isCurrent) {
    return {
      widthPx: TICK_ACTIVE_IDLE_WIDTH_PX,
      opacity: 0.92,
      isFocal: true,
    };
  }
  if (isBookmarked) {
    return {
      widthPx: TICK_BOOKMARK_IDLE_WIDTH_PX,
      opacity: 0.72,
      isFocal: false,
    };
  }
  return {
    widthPx: TICK_MIN_WIDTH_PX,
    opacity: 0.34,
    isFocal: false,
  };
}

export function computeFisheyeTickStyle(args: {
  readonly index: number;
  readonly focalPosition: number | null;
  readonly isCurrent: boolean;
  readonly isBookmarked: boolean;
}): FisheyeTickStyle {
  if (args.focalPosition === null) {
    return computeIdleTickStyle(args.isCurrent, args.isBookmarked);
  }
  const dist = Math.abs(args.index - args.focalPosition);
  let influence = 0;
  if (dist < FISHEYE_RADIUS_STEPS) {
    influence = 0.5 * (1 + Math.cos((Math.PI * dist) / FISHEYE_RADIUS_STEPS));
  }
  const rawWidth = TICK_MIN_WIDTH_PX + (TICK_MAX_WIDTH_PX - TICK_MIN_WIDTH_PX) * influence;
  return {
    widthPx: Math.round(rawWidth * 10) / 10,
    opacity: Math.round((0.32 + 0.68 * influence) * 100) / 100,
    isFocal: dist < focalDistance,
  };
}

export function computeHoveredIndexFromOffset(
  offsetY: number,
  pitchPx: number,
  itemCount: number
): number {
  if (itemCount <= 0) return 0;
  const raw = Math.floor(offsetY / pitchPx);
  return Math.max(0, Math.min(itemCount - 1, raw));
}

export function computePreviewCardTop(args: {
  readonly tickCenterY: number;
  readonly containerHeight: number;
  readonly cardEstimatedHeight: number;
}): number {
  const maxTop = Math.max(cardInset, args.containerHeight - args.cardEstimatedHeight - cardInset);
  const centered = args.tickCenterY - args.cardEstimatedHeight / 2;
  return Math.round(Math.max(cardInset, Math.min(maxTop, centered)));
}
