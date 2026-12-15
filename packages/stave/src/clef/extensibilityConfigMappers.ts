import type {
  ConfigImportApplyResponse,
  ConfigImportApplySummary,
  ConfigImportCandidate,
  ConfigImportCandidateItem,
  ConfigImportCategoryName,
  ConfigImportPreviewResponse,
  ConfigImportPreviewSummary,
  ConfigImportSourceName,
} from "@solir/protocol";

const IMPORT_SOURCE_MAP: Readonly<Record<string, ConfigImportSourceName>> = {
  claude: "claude",
  codex: "codex",
  antigravity: "antigravity",
  desktop: "desktop",
};

const IMPORT_CATEGORY_MAP: Readonly<Record<string, ConfigImportCategoryName>> = {
  agents_md: "agents_md",
  skill: "skill",
  mcp_server: "mcp_server",
  hook: "hook",
  memory: "memory",
};

function mapConfigImportCandidate(pb: ConfigImportCandidate): ConfigImportCandidateItem {
  return {
    id: pb.id,
    source: IMPORT_SOURCE_MAP[pb.source] ?? "claude",
    category: IMPORT_CATEGORY_MAP[pb.category] ?? "agents_md",
    name: pb.name,
    sourcePath: pb.sourcePath,
    preview: pb.preview,
    contentSha256: pb.contentSha256,
    alreadyImported: pb.alreadyImported,
    requiresTrustApproval: pb.requiresTrustApproval,
  };
}

export function mapConfigImportPreview(
  pb: ConfigImportPreviewResponse
): ConfigImportPreviewSummary {
  return {
    candidates: pb.candidates.map(mapConfigImportCandidate),
    discoveryGranted: pb.discoveryGranted,
  };
}

export function mapConfigImportApply(pb: ConfigImportApplyResponse): ConfigImportApplySummary {
  return {
    importedCount: pb.importedCount,
    skippedCount: pb.skippedCount,
    importedIds: [...pb.importedIds],
    warnings: [...pb.warnings],
  };
}
