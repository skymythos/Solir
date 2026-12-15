import {
  ClefOp,
  ConfigImportApplyRequestSchema,
  ConfigImportApplyResponseSchema,
  ConfigImportPreviewRequestSchema,
  ConfigImportPreviewResponseSchema,
  type ConfigImportPreviewSummary,
} from "@solir/protocol";
import { mapConfigImportApply, mapConfigImportPreview } from "../clef/extensibilityMappers";
import type { ParsedIntentByKind } from "../intents";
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

function markPreviewImported(
  preview: ConfigImportPreviewSummary | null,
  importedIds: readonly string[]
): ConfigImportPreviewSummary | null {
  if (!preview || importedIds.length === 0) return preview;
  const importedSet = new Set(importedIds);
  return {
    ...preview,
    candidates: preview.candidates.map((candidate) => {
      if (importedSet.has(candidate.id)) return { ...candidate, alreadyImported: true };
      return candidate;
    }),
  };
}

export async function handleConfigImportPreview(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"configImport.preview">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to preview config import", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.CONFIG_IMPORT_PREVIEW,
      reqSchema: ConfigImportPreviewRequestSchema,
      reqInit: { sources: [...(intent.sources ?? [])] },
      resSchema: ConfigImportPreviewResponseSchema,
    });
    ctx.store.setState({ configImportPreview: mapConfigImportPreview(res) });
  });
}

export async function handleConfigImportApply(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"configImport.apply">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to apply config import", async () => {
    const summary = mapConfigImportApply(
      await ctx.clef.call({
        op: ClefOp.CONFIG_IMPORT_APPLY,
        reqSchema: ConfigImportApplyRequestSchema,
        reqInit: {
          candidateIds: [...intent.candidateIds],
          targetProjectId: intent.targetProjectId ?? "",
        },
        resSchema: ConfigImportApplyResponseSchema,
      })
    );
    ctx.store.setState((s) => ({
      configImportLastApply: summary,
      configImportPreview: markPreviewImported(s.configImportPreview, summary.importedIds),
    }));
    ctx.showToast(`Imported ${summary.importedCount} configuration item(s)`);
  });
}
