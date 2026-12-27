import {
  ClefOp,
  SessionImportApplyRequestSchema,
  SessionImportApplyResponseSchema,
  SessionImportPreviewRequestSchema,
  SessionImportPreviewResponseSchema,
  type ExternalSessionCandidateSummary,
} from "@solir/protocol";
import { mapSessionImportApply, mapSessionImportPreview } from "../clef/sessionImportMappers";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

async function runWithSessionImportBusy(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ externalSessionImportBusy: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ externalSessionImportBusy: false });
  }
}

function markSessionCandidatesImported(
  candidates: readonly ExternalSessionCandidateSummary[],
  requestedIds: readonly string[],
  importedCount: number
): readonly ExternalSessionCandidateSummary[] {
  if (importedCount <= 0 || requestedIds.length === 0) return candidates;
  const importedSet = new Set(requestedIds);
  return candidates.map((candidate) => {
    if (importedSet.has(candidate.id)) return { ...candidate, alreadyImported: true };
    return candidate;
  });
}

export async function handleSessionImportPreview(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"sessionImport.preview">
): Promise<void> {
  await runWithSessionImportBusy(ctx, "Failed to scan CLI session history", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_IMPORT_PREVIEW,
      reqSchema: SessionImportPreviewRequestSchema,
      reqInit: { sources: [...(intent.sources ?? [])] },
      resSchema: SessionImportPreviewResponseSchema,
    });
    const mapped = mapSessionImportPreview(res);
    ctx.store.setState({
      externalSessionCandidates: mapped.candidates,
      externalSessionDiscoveryGranted: mapped.discoveryGranted,
      externalSessionScanned: true,
    });
  });
}

export async function handleSessionImportApply(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"sessionImport.apply">
): Promise<void> {
  await runWithSessionImportBusy(ctx, "Failed to import CLI sessions", async () => {
    const result = mapSessionImportApply(
      await ctx.clef.call({
        op: ClefOp.SESSION_IMPORT_APPLY,
        reqSchema: SessionImportApplyRequestSchema,
        reqInit: {
          candidateIds: [...intent.candidateIds],
          targetProjectId: intent.targetProjectId ?? "",
        },
        resSchema: SessionImportApplyResponseSchema,
      })
    );
    ctx.store.setState((s) => ({
      lastSessionImportResult: result,
      externalSessionCandidates: markSessionCandidatesImported(
        s.externalSessionCandidates,
        intent.candidateIds,
        result.importedCount
      ),
    }));
    ctx.showToast(`Imported ${result.importedCount} session(s)`);
  });
}
