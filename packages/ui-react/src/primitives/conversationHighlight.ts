import type { ConversationMatch, StaveState } from "@solir/stave";

const minimumScrollInset = 48;

export const sideSelector = '[data-testid="solir-side-chat"]';

function renderedText(node: HTMLElement) {
  const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let rendered = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n instanceof Text)) continue;
    nodes.push(n);
    rendered += n.data;
  }
  return { nodes, rendered };
}

function rangeFor(nodes: Text[], start: number, end: number) {
  if (start < 0) return;
  const range = nodes[0]?.ownerDocument.createRange();
  if (!range) return;
  let pos = 0;
  for (const node of nodes) {
    const next = pos + node.length;
    if (pos <= start && start < next) range.setStart(node, start - pos);
    if (end <= next) {
      range.setEnd(node, end - pos);
      return range;
    }
    pos = next;
  }
}

function nthMatch(rendered: string, source: string, needle: string, offset: number) {
  const base = rendered.indexOf(source);
  if (base >= 0) return base + offset;
  let first = rendered.indexOf(needle);
  let pos = source.indexOf(needle);
  while (pos >= 0 && pos < offset && first >= 0) {
    pos = source.indexOf(needle, pos + needle.length);
    first = rendered.indexOf(needle, first + needle.length);
  }
  return first;
}

function ranges(node: HTMLElement, text: string, matches: readonly ConversationMatch[]) {
  const { nodes, rendered } = renderedText(node);
  return matches.flatMap((hit) => {
    const needle = text.slice(hit.offset, hit.offset + hit.length);
    if (!needle) return [];
    const start = nthMatch(rendered, text, needle, hit.offset);
    const range = rangeFor(nodes, start, start + needle.length);
    if (range) return [range];
    return [];
  });
}

function showRange(row: HTMLElement, range?: Range) {
  const viewport = row.closest<HTMLElement>("[data-following]");
  if (!viewport) return;
  const bounds = viewport.getBoundingClientRect();
  const rect = range?.getBoundingClientRect?.() ?? row.getBoundingClientRect();
  if (rect.top >= bounds.top + 48 && rect.bottom <= bounds.bottom) return;
  viewport.scrollTop += rect.top - bounds.top - Math.max(minimumScrollInset, bounds.height * 0.26);
}

function highlightKey(el: HTMLElement) {
  if (el.closest(sideSelector)) return "solir-find-side";
  return "solir-find";
}

export function markMatch(row: HTMLElement, content: string, hit: ConversationMatch) {
  row.dataset.conversationHit = "true";
  const [range] = ranges(row, content, [hit]);
  const css = row.ownerDocument.defaultView?.CSS;
  const key = highlightKey(row);
  if (range && css?.highlights && typeof Highlight !== "undefined") {
    const active = new Highlight(range);
    active.priority = 1;
    css.highlights.set(key, active);
  }
  showRange(row, range);
  return () => {
    delete row.dataset.conversationHit;
    css?.highlights?.delete(key);
  };
}

export function highlightVisible(
  el: HTMLDivElement,
  hits: readonly ConversationMatch[],
  read: () => StaveState
) {
  const css = el.ownerDocument.defaultView?.CSS;
  if (!css?.highlights || typeof Highlight === "undefined") return;
  const key = highlightKey(el) + "-others";
  const grouped = new Map<string, ConversationMatch[]>();
  for (const hit of hits) {
    const matches = grouped.get(hit.blockId) ?? [];
    matches.push(hit);
    grouped.set(hit.blockId, matches);
  }
  let id = 0;
  const update = () => {
    id = 0;
    const highlight = new Highlight();
    const blocks = read().blocksById;
    for (const row of el.querySelectorAll<HTMLElement>("[data-block-id]")) {
      const blockId = row.dataset.blockId ?? "";
      const list = grouped.get(blockId);
      const block = blocks[blockId];
      if (!list || !block) continue;
      const content = block.content || block.title || block.meta?.command || "";
      ranges(row, content, list).forEach((range) => highlight.add(range));
    }
    css.highlights.set(key, highlight);
  };
  const observer = new MutationObserver(() => {
    if (!id) id = requestAnimationFrame(update);
  });
  observer.observe(el, { childList: true, subtree: true, characterData: true });
  update();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(id);
    css.highlights.delete(key);
  };
}
