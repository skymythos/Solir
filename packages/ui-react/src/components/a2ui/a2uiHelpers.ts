import type { ReactNode } from "react";
import {
  isPlainRecord,
  resolveDynamicValue,
  type A2uiComponentNode,
  type A2uiSurfaceSnapshot,
  type IntentDispatcher,
  type JsonObject,
  type JsonValue,
} from "@solir/stave";
import type { MessageKey } from "../../i18n";

export type A2uiTranslateFn = (key: MessageKey) => string;

export interface A2uiRenderContext {
  readonly sessionId: string;
  readonly blockId: string;
  readonly snapshot: A2uiSurfaceSnapshot;
  readonly submitting: boolean;
  readonly dispatch: IntentDispatcher["dispatch"];
  readonly t: A2uiTranslateFn;
  readonly renderChild: (componentId: string, depth: number, scopePath?: string) => ReactNode;
}

export type A2uiNodeRenderer = (
  node: A2uiComponentNode,
  ctx: A2uiRenderContext,
  depth: number,
  scopePath?: string
) => ReactNode;

export function resolveStringProp(
  ctx: A2uiRenderContext,
  raw: unknown,
  scopePath?: string
): string {
  const resolved = resolveDynamicValue(ctx.snapshot.dataModel, raw, scopePath);
  if (typeof resolved === "string") return resolved;
  if (typeof resolved === "number" || typeof resolved === "boolean") {
    return String(resolved);
  }
  return "";
}

export function resolveNumberProp(
  ctx: A2uiRenderContext,
  raw: unknown,
  fallback: number,
  scopePath?: string
): number {
  const resolved = resolveDynamicValue(ctx.snapshot.dataModel, raw, scopePath);
  if (typeof resolved === "number" && Number.isFinite(resolved)) return resolved;
  return fallback;
}

export function resolveBooleanProp(
  ctx: A2uiRenderContext,
  raw: unknown,
  scopePath?: string
): boolean {
  const resolved = resolveDynamicValue(ctx.snapshot.dataModel, raw, scopePath);
  return Boolean(resolved);
}

export function resolveStringListProp(
  ctx: A2uiRenderContext,
  raw: unknown,
  scopePath?: string
): readonly string[] {
  const resolved = resolveDynamicValue(ctx.snapshot.dataModel, raw, scopePath);
  if (Array.isArray(resolved)) {
    return resolved.filter((item): item is string => typeof item === "string");
  }
  if (typeof resolved === "string" && resolved) return [resolved];
  return [];
}

export function resolveBoundPath(raw: unknown, scopePath?: string): string | null {
  if (!isPlainRecord(raw)) return null;
  const p = raw["@path"];
  if (typeof p !== "string" || !p.trim()) return null;
  if (p.startsWith("/")) return p;
  if (scopePath && scopePath.startsWith("/")) {
    if (scopePath === "/") return `/${p}`;
    return `${scopePath}/${p}`;
  }
  return `/${p}`;
}

export function dispatchBoundValue(
  ctx: A2uiRenderContext,
  path: string | null,
  value: JsonValue
): void {
  if (!path) return;
  void ctx.dispatch({
    kind: "a2ui.setDataValue",
    blockId: ctx.blockId,
    path,
    value,
  });
}

export function isSafeHttpOrImageUrl(raw: string, allowDataImage: boolean): boolean {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return true;
  }
  if (allowDataImage && trimmed.startsWith("data:image/")) {
    return true;
  }
  return false;
}

export function readPropsObject(node: A2uiComponentNode): JsonObject {
  return node.props;
}
