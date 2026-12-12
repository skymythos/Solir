import type { JsonObject, JsonValue } from "../types/json";
import {
  getPointerValue,
  isPlainRecord,
  parseJsonPointer,
  resolveRelativePointer,
  setPointerValue,
} from "./pointer";
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  type A2uiComponentNode,
  type A2uiMessage,
  type A2uiSurfaceSnapshot,
} from "./types";

export { getPointerValue, isPlainRecord, parseJsonPointer, setPointerValue };

function isPrimitiveJson(raw: unknown): raw is string | number | boolean | null {
  return (
    raw === null || typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean"
  );
}

export function resolveDynamicValue(
  dataModel: JsonObject,
  raw: unknown,
  scopePath?: string
): JsonValue | undefined {
  if (raw === undefined) return undefined;
  if (isPrimitiveJson(raw)) return raw;
  if (Array.isArray(raw)) {
    return raw.map((item) => resolveDynamicValue(dataModel, item, scopePath) ?? null);
  }
  if (!isPlainRecord(raw)) return undefined;
  const pathVal = raw["@path"];
  if (typeof pathVal === "string") {
    return getPointerValue(dataModel, resolveRelativePointer(pathVal, scopePath));
  }
  return raw;
}

export function resolveActionContext(
  dataModel: JsonObject,
  template: unknown,
  scopePath?: string
): JsonObject {
  if (!isPlainRecord(template)) return {};
  const out: Record<string, JsonValue | undefined> = {};
  for (const [k, rawVal] of Object.entries(template)) {
    const resolved = resolveDynamicValue(dataModel, rawVal, scopePath);
    if (resolved !== undefined) {
      out[k] = resolved;
    }
  }
  return out;
}

function parseComponentNode(raw: JsonObject): A2uiComponentNode | null {
  const id = raw.id;
  const component = raw.component;
  if (typeof id !== "string" || !id.trim()) return null;
  if (typeof component !== "string" || !component.trim()) return null;
  const catalogId = raw["@catalogId"];
  let resolvedCatalog: string | undefined;
  if (typeof catalogId === "string" && catalogId.trim()) {
    resolvedCatalog = catalogId.trim();
  }
  return { id, component, catalogId: resolvedCatalog, props: raw };
}

const A2UI_OP_KEYS = [
  "createSurface",
  "updateComponents",
  "updateDataModel",
  "deleteSurface",
] as const;

function hasValidSurfacePayload(raw: JsonObject, opKey: string): boolean {
  const body = raw[opKey];
  return isPlainRecord(body) && typeof body.surfaceId === "string";
}

function validateA2uiMessage(raw: unknown): A2uiMessage | null {
  if (!isPlainRecord(raw) || raw.version !== A2UI_PROTOCOL_VERSION) return null;
  for (const key of A2UI_OP_KEYS) {
    if (hasValidSurfacePayload(raw, key)) {
      return raw as unknown as A2uiMessage;
    }
  }
  return null;
}

function extractRawObjects(raw: string): readonly unknown[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error("A2UI JSON array expected");
    }
    return parsed;
  }
  const lines = trimmed.split(/\r?\n/);
  const out: unknown[] = [];
  for (const line of lines) {
    const clean = line.trim();
    if (!clean) continue;
    out.push(JSON.parse(clean));
  }
  return out;
}

export function parseA2uiNDJSON(raw: string): readonly A2uiMessage[] {
  const objects = extractRawObjects(raw);
  const messages: A2uiMessage[] = [];
  for (const obj of objects) {
    const msg = validateA2uiMessage(obj);
    if (!msg) {
      throw new Error("Invalid A2UI v1.0 message envelope");
    }
    messages.push(msg);
  }
  return messages;
}

function mergeComponents(
  prevMap: Readonly<Record<string, A2uiComponentNode>>,
  list: readonly JsonObject[] | undefined
): Readonly<Record<string, A2uiComponentNode>> {
  if (!Array.isArray(list) || list.length === 0) return prevMap;
  const next: Record<string, A2uiComponentNode> = { ...prevMap };
  for (const item of list) {
    if (!isPlainRecord(item)) continue;
    const node = parseComponentNode(item);
    if (node) {
      next[node.id] = node;
    }
  }
  return next;
}

function applyCreateSurface(
  msg: Extract<A2uiMessage, { createSurface: unknown }>
): A2uiSurfaceSnapshot {
  const cs = msg.createSurface;
  let initialModel: JsonObject = {};
  if (isPlainRecord(cs.dataModel)) {
    initialModel = cs.dataModel;
  }
  return {
    surfaceId: cs.surfaceId,
    catalogId: cs.catalogId || A2UI_BASIC_CATALOG_ID,
    deleted: false,
    componentsById: mergeComponents({}, cs.components),
    dataModel: initialModel,
  };
}

function applySingleMessage(
  prev: A2uiSurfaceSnapshot | null,
  msg: A2uiMessage
): A2uiSurfaceSnapshot | null {
  if ("createSurface" in msg) return applyCreateSurface(msg);
  if (!prev) return null;
  if ("updateComponents" in msg) {
    if (msg.updateComponents.surfaceId !== prev.surfaceId) return prev;
    return {
      ...prev,
      componentsById: mergeComponents(prev.componentsById, msg.updateComponents.components),
    };
  }
  if ("updateDataModel" in msg) {
    if (msg.updateDataModel.surfaceId !== prev.surfaceId) return prev;
    return {
      ...prev,
      dataModel: setPointerValue(
        prev.dataModel,
        msg.updateDataModel.path ?? "/",
        msg.updateDataModel.value ?? null
      ),
    };
  }
  if (msg.deleteSurface.surfaceId !== prev.surfaceId) return prev;
  return { ...prev, deleted: true };
}

export function reduceA2uiMessages(
  prev: A2uiSurfaceSnapshot | null,
  messages: readonly A2uiMessage[]
): A2uiSurfaceSnapshot | null {
  let cur = prev;
  for (const msg of messages) {
    cur = applySingleMessage(cur, msg);
  }
  return cur;
}
