import type { PluginEntryItem } from "@solir/protocol";
import { runWithErrorToast, type ControllerContext } from "./types";

export async function runWithExtensibilityLoading(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ extensibilityLoading: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ extensibilityLoading: false });
  }
}

export function upsertPluginEntry(
  list: readonly PluginEntryItem[],
  entry: PluginEntryItem
): readonly PluginEntryItem[] {
  const idx = list.findIndex((item) => item.id === entry.id);
  if (idx === -1) return [...list, entry];
  return list.map((item, i) => {
    if (i === idx) return entry;
    return item;
  });
}
