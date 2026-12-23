import type { PluginEntryItem } from "@solir/protocol";
import type { FileDocument } from "./viewTypes";
import { completeFile } from "./fileDocuments";
import type { FileHandler } from "./viewerTypes";
export type * from "./viewerTypes";

export function fileHandlers(plugins: readonly PluginEntryItem[], path: string) {
  const extension = path.toLowerCase().match(/\.[a-z\d_+-]{1,31}$/)?.[0];
  const handlers: FileHandler[] = [];
  if (!extension) return handlers;
  for (const plugin of plugins) {
    if (!plugin.installed || !plugin.enabled || !plugin.signatureVerified) continue;
    const eligible = plugin.viewers?.filter((v) => v.key && v.extensions.includes(extension)) ?? [];
    for (const { key, title } of eligible) {
      handlers.push({ key, title, extension, plugin: plugin.name });
    }
  }
  return handlers.toSorted((a, b) => a.title.localeCompare(b.title));
}

export function readyForViewer(file: FileDocument) {
  return (
    !!file.revision &&
    completeFile(file) &&
    !file.loading &&
    !file.saving &&
    !file.error &&
    !file.conflict &&
    file.draft === undefined
  );
}
