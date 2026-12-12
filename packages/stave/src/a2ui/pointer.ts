import type { JsonObject, JsonValue } from "../types/json";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function isPlainRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unescapePointerToken(raw: string): string {
  return raw.replace(/~1/g, "/").replace(/~0/g, "~");
}

export function parseJsonPointer(pointer: string): readonly string[] | null {
  if (pointer === "" || pointer === "/") return [];
  if (!pointer.startsWith("/")) return null;
  const rawParts = pointer.slice(1).split("/");
  const segments: string[] = [];
  for (const part of rawParts) {
    const clean = unescapePointerToken(part);
    if (FORBIDDEN_SEGMENTS.has(clean)) return null;
    segments.push(clean);
  }
  return segments;
}

export function resolveRelativePointer(path: string, scopePath?: string): string {
  if (path.startsWith("/")) return path;
  if (!scopePath || !scopePath.startsWith("/")) return `/${path}`;
  if (scopePath === "/") return `/${path}`;
  return `${scopePath}/${path}`;
}

function readArraySegment(arr: readonly JsonValue[], seg: string): JsonValue | undefined {
  const idx = Number(seg);
  if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length) return undefined;
  return arr[idx];
}

export function getPointerValue(root: JsonValue, pointer: string): JsonValue | undefined {
  const segments = parseJsonPointer(pointer);
  if (!segments) return undefined;
  let cur: JsonValue | undefined = root;
  for (const seg of segments) {
    if (Array.isArray(cur)) {
      cur = readArraySegment(cur, seg);
      continue;
    }
    if (!isPlainRecord(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function updateArrayAtSegment(
  arr: readonly JsonValue[],
  seg: string,
  rest: readonly string[],
  value: JsonValue
): readonly JsonValue[] {
  const idx = Number(seg);
  if (!Number.isInteger(idx) || idx < 0 || idx > arr.length) return arr;
  if (rest.length === 0) {
    const next = [...arr];
    if (value === null && idx < next.length) {
      next.splice(idx, 1);
      return next;
    }
    next[idx] = value;
    return next;
  }
  const child = arr[idx] ?? {};
  const next = [...arr];
  next[idx] = setAtSegments(child, rest, value);
  return next;
}

function setAtSegments(node: JsonValue, segments: readonly string[], value: JsonValue): JsonValue {
  const head = segments[0];
  if (head === undefined) return value;
  const tail = segments.slice(1);
  if (Array.isArray(node)) {
    return updateArrayAtSegment(node, head, tail, value);
  }
  const base: Record<string, JsonValue | undefined> = {};
  if (isPlainRecord(node)) {
    Object.assign(base, node);
  }
  if (tail.length === 0) {
    if (value === null) {
      delete base[head];
      return base;
    }
    base[head] = value;
    return base;
  }
  const child = base[head] ?? {};
  base[head] = setAtSegments(child, tail, value);
  return base;
}

export function setPointerValue(root: JsonObject, pointer: string, value: JsonValue): JsonObject {
  const segments = parseJsonPointer(pointer);
  if (!segments) return root;
  if (segments.length === 0) {
    if (isPlainRecord(value)) return value;
    return {};
  }
  const updated = setAtSegments(root, segments, value);
  if (isPlainRecord(updated)) return updated;
  return root;
}
