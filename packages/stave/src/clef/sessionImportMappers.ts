import type {
  ExternalSessionCandidate,
  ExternalSessionCandidateSummary,
  SessionImportApplyResponse,
  SessionImportApplyResult,
  SessionImportPreviewResponse,
  SessionImportPreviewResult,
} from "@solir/protocol";

export function mapExternalSessionCandidate(
  pb: ExternalSessionCandidate
): ExternalSessionCandidateSummary {
  return {
    id: pb.id,
    source: pb.source,
    title: pb.title,
    sourcePath: pb.sourcePath,
    projectCwd: pb.projectCwd,
    messageCount: pb.messageCount,
    preview: pb.preview,
    updatedAtUnix: Number(pb.updatedAtUnix),
    alreadyImported: pb.alreadyImported,
  };
}

export function mapSessionImportPreview(
  pb: SessionImportPreviewResponse
): SessionImportPreviewResult {
  return {
    candidates: pb.candidates.map(mapExternalSessionCandidate),
    discoveryGranted: pb.discoveryGranted,
  };
}

export function mapSessionImportApply(pb: SessionImportApplyResponse): SessionImportApplyResult {
  return {
    importedCount: pb.importedCount,
    skippedCount: pb.skippedCount,
    createdSessionIds: [...pb.createdSessionIds],
    warnings: [...pb.warnings],
  };
}
