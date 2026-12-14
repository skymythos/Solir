import {
  InstallMethodKind as PbInstallKind,
  ToolSource as PbToolSource,
  type HostAppEntry,
  type HostAppEntrySummary,
  type ToolEntry,
  type ToolEntrySummary,
  type ToolInstallOption,
  type ToolRuntimeCandidateSummary,
} from "@solir/protocol";

const TOOL_SOURCE_MAP: Readonly<Record<number, ToolEntrySummary["source"]>> = {
  [PbToolSource.NONE]: "none",
  [PbToolSource.SANDBOX]: "sandbox",
  [PbToolSource.HOST]: "host",
  [PbToolSource.CUSTOM_PATH]: "custom_path",
  [PbToolSource.DESKTOP_APP]: "desktop_app",
  [PbToolSource.DESKTOP_BRIDGE]: "desktop_bridge",
};

const INSTALL_KIND_MAP: Readonly<Record<number, ToolInstallOption["kind"]>> = {
  [PbInstallKind.OFFICIAL_BINARY]: "official_binary",
  [PbInstallKind.MISE]: "mise",
  [PbInstallKind.HOMEBREW]: "homebrew",
  [PbInstallKind.NPM]: "npm",
  [PbInstallKind.CARGO]: "cargo",
};

function mapToolCandidate(c: ToolEntry["candidates"][number]): ToolRuntimeCandidateSummary {
  return {
    source: TOOL_SOURCE_MAP[c.source] ?? "none",
    originLabel: c.originLabel,
    binaryPath: c.binaryPath,
    version: c.version,
    capabilityTier: c.capabilityTier,
    runnable: c.runnable,
  };
}

export function mapToolEntry(pb: ToolEntry): ToolEntrySummary {
  return {
    id: pb.id,
    name: pb.name,
    installed: pb.installed,
    source: TOOL_SOURCE_MAP[pb.source] ?? "none",
    binaryPath: pb.binaryPath,
    customPath: pb.customPath,
    version: pb.version,
    authenticated: pb.authenticated,
    loginHint: pb.loginHint,
    installMethods: pb.installMethods.map((m) => ({
      kind: INSTALL_KIND_MAP[m.kind] ?? "official_binary",
      label: m.label,
      command: m.command,
      available: m.available,
    })),
    runtimeOrigin: pb.runtimeOrigin || undefined,
    capabilityTier: pb.capabilityTier || undefined,
    candidates: pb.candidates.map(mapToolCandidate),
    latestVersion: pb.latestVersion || undefined,
    updateAvailable: Boolean(pb.updateAvailable),
    releaseNotesUrl: pb.releaseNotesUrl || undefined,
    checkedAtUnix: Number(pb.checkedAtUnix ?? 0n),
    upgradeMethod: pb.upgradeMethod || undefined,
  };
}

export function mapHostAppEntry(pb: HostAppEntry): HostAppEntrySummary {
  return {
    id: pb.id,
    name: pb.name,
    category: pb.category,
    appPath: pb.appPath,
    installed: pb.installed,
  };
}
