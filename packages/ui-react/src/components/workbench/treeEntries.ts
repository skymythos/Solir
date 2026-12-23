import type { KeyboardEvent } from "react";
import type { DiffFileSummary, WorkspaceFileNode } from "@solir/protocol";
export { writableCopy } from "@solir/stave";

export type TreeEntry = {
  path: string;
  name: string;
  folder: boolean;
  depth: number;
  change?: DiffFileSummary;
};
type Branch = { dirs: Map<string, Branch>; leaves: TreeEntry[]; path: string };
function branch(path: string): Branch {
  return { path, dirs: new Map(), leaves: [] };
}

function insert(root: Branch, path: string, isDir: boolean, change?: DiffFileSummary) {
  const parts = path.split("/");
  const name = parts.at(-1) ?? path;
  if (!isDir) parts.pop();
  let dir = root;
  for (const part of parts) {
    let next = dir.dirs.get(part);
    if (!next) {
      next = branch([dir.path, part].filter(Boolean).join("/"));
      dir.dirs.set(part, next);
    }
    dir = next;
  }
  if (!isDir) dir.leaves.push({ path, name, folder: false, depth: parts.length, change });
}

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function appendBranch(dir: Branch, depth: number, out: TreeEntry[]) {
  for (const [name, child] of [...dir.dirs].toSorted(([a], [b]) => order.compare(a, b))) {
    out.push({ name, path: child.path, folder: true, depth });
    appendBranch(child, depth + 1, out);
  }
  out.push(...dir.leaves.toSorted((a, b) => order.compare(a.name, b.name)));
}

export function treeEntries(
  files: readonly WorkspaceFileNode[],
  diffs: readonly DiffFileSummary[],
  onlyChanges: boolean,
  filter: string
) {
  const changes = new Map(diffs.map((item) => [item.path, item]));
  const root = branch("");
  const pattern = filter.trim().toLowerCase();
  const result: TreeEntry[] = [];
  for (const entry of files) {
    if (onlyChanges) break;
    if (entry.path.toLowerCase().includes(pattern))
      insert(root, entry.path, entry.kind === "directory", changes.get(entry.path));
    changes.delete(entry.path);
  }
  for (const [path, change] of changes) {
    if (path.toLowerCase().includes(pattern)) insert(root, path, false, change);
  }
  appendBranch(root, 0, result);
  return result;
}

export function visibleEntries(
  entries: readonly TreeEntry[],
  folded: readonly string[] | undefined
) {
  if (!folded?.length) return entries;
  const hidden = new Set(folded);
  let depth = Infinity;
  return entries.filter((entry) => {
    if (entry.depth > depth) return false;
    depth = Infinity;
    if (entry.folder && hidden.has(entry.path)) depth = entry.depth;
    return true;
  });
}

function parentRow(active: HTMLButtonElement) {
  const depth = Number(active.dataset.treeDepth);
  let row = active.previousElementSibling;
  while (row instanceof HTMLButtonElement) {
    if (Number(row.dataset.treeDepth) < depth) return row;
    row = row.previousElementSibling;
  }
  return null;
}
function firstChild(active: HTMLButtonElement) {
  const row = active.nextElementSibling;
  if (
    row instanceof HTMLButtonElement &&
    Number(row.dataset.treeDepth) > Number(active.dataset.treeDepth)
  )
    return row;
  return null;
}

export function moveRow(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const active = event.target;
  const open = active.getAttribute("aria-expanded");
  if (
    (event.key === "ArrowLeft" && open === "true") ||
    (event.key === "ArrowRight" && open === "false")
  ) {
    event.preventDefault();
    return active.click();
  }
  const targets: Record<string, Element | null> = {
    ArrowUp: active.previousElementSibling,
    ArrowDown: active.nextElementSibling,
    Home: event.currentTarget.firstElementChild,
    End: event.currentTarget.lastElementChild,
  };
  let item = targets[event.key];
  if (event.key === "ArrowLeft") item = parentRow(active);
  if (event.key === "ArrowRight") item = firstChild(active);
  if (!(item instanceof HTMLButtonElement)) return;
  event.preventDefault();
  item.focus();
}
