import { useState } from "react";
import { Check, Copy, Download, Sparkles } from "lucide-react";
import type {
  SandboxState,
  ToolEntrySummary,
  ToolInstallOption,
  ToolRuntimeCandidateSummary,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

export const AUTO_RUNTIME_CHOICE = "__auto__";
export { ToolUpdateControls } from "./HostCliUpdateControls";

export const IMPORTABLE_AUTH_TOOLS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "agy",
  "gemini",
  "qwen",
]);

export function resolveActiveProfileHome(sandbox: SandboxState | null): {
  profileId: string;
  profileHome: string;
} {
  const profileId = sandbox?.activeProfileId || "default";
  const matched = sandbox?.profiles.find((p) => p.id === profileId);
  if (matched?.homePath) {
    return { profileId, profileHome: matched.homePath };
  }
  if (sandbox?.rootPath) {
    return { profileId, profileHome: `${sandbox.rootPath}/profiles/${profileId}/home` };
  }
  return { profileId, profileHome: "" };
}

export function formatOriginVersionLabel(
  origin: string | undefined,
  version: string | undefined
): string {
  const cleanOrigin = origin?.trim() ?? "";
  const cleanVer = version?.trim() ?? "";
  if (cleanOrigin && cleanVer) return `${cleanOrigin} · v${cleanVer}`;
  if (cleanOrigin) return cleanOrigin;
  if (cleanVer) return `v${cleanVer}`;
  return "";
}

export function resolveCandidateDisplay(cand: ToolRuntimeCandidateSummary): string {
  const label = formatOriginVersionLabel(cand.originLabel, cand.version);
  if (label) return label;
  return cand.binaryPath;
}

export function resolveActiveOriginBadge(tool: ToolEntrySummary): string {
  const candidates = tool.candidates ?? [];
  if (tool.source === "custom_path" && tool.binaryPath) {
    const matched = candidates.find(
      (c) => c.binaryPath === tool.binaryPath && c.source !== "custom_path"
    );
    if (matched) return resolveCandidateDisplay(matched);
  }
  return formatOriginVersionLabel(tool.runtimeOrigin, tool.version);
}

export function collectSwitchableCandidates(
  tool: ToolEntrySummary
): readonly ToolRuntimeCandidateSummary[] {
  const candidates = tool.candidates ?? [];
  const seen = new Set<string>();
  const out: ToolRuntimeCandidateSummary[] = [];
  for (const cand of candidates) {
    if (!cand.runnable || !cand.binaryPath) continue;
    const dupCustom =
      cand.source === "custom_path" &&
      candidates.some((o) => o.source !== "custom_path" && o.binaryPath === cand.binaryPath);
    if (dupCustom || seen.has(cand.binaryPath)) continue;
    seen.add(cand.binaryPath);
    out.push(cand);
  }
  return out;
}

export function pickPreferredInstallMethod(tool: ToolEntrySummary): ToolInstallOption | undefined {
  const available = tool.installMethods.find((m) => m.available);
  if (available) return available;
  return tool.installMethods[0];
}

function buildIsolatedLoginCommand(profileHome: string, loginHint: string): string {
  if (!profileHome) return loginHint;
  return `HOME="${profileHome}" ${loginHint}`;
}

export function SandboxOtherAccountBox({
  loginHint,
  profileHome,
}: {
  readonly loginHint: string;
  readonly profileHome: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const cmd = buildIsolatedLoginCommand(profileHome, loginHint);

  const handleCopy = async () => {
    await navigator.clipboard?.writeText(cmd);
    setCopied(true);
  };

  let copyLabel = t("settings.hostCliCopyCmd");
  let CopyIcon = Copy;
  if (copied) {
    copyLabel = t("settings.hostCliCopied");
    CopyIcon = Check;
  }

  return (
    <div className="mt-2 space-y-1.5 rounded-md border border-border/70 bg-background/70 p-2">
      <p className="text-[11px] text-muted-foreground">{t("settings.hostCliOtherAccountHint")}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded border border-border/60 bg-secondary/50 px-2 py-1 font-mono text-[11px] text-foreground">
          {cmd}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 shrink-0 px-2 text-[11px]"
          onClick={() => void handleCopy()}
        >
          <CopyIcon className="mr-1 size-3" />
          {copyLabel}
        </Button>
      </div>
    </div>
  );
}

export function ToolImportAction({
  toolId,
  profileId,
}: {
  readonly toolId: string;
  readonly profileId: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [importing, setImporting] = useState(false);

  const handleImport = async () => {
    setImporting(true);
    try {
      await dispatch({ kind: "sandbox.importAuth", toolId, profileId });
    } finally {
      setImporting(false);
    }
  };

  let label = t("settings.hostCliImportButton");
  if (importing) label = t("settings.hostCliImporting");

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 px-2 text-[11px]"
      disabled={importing}
      onClick={() => void handleImport()}
    >
      <Download className="mr-1 size-3" />
      {label}
    </Button>
  );
}

export function ToolInstallAction({
  tool,
  method,
  emphasized,
}: {
  readonly tool: ToolEntrySummary;
  readonly method: ToolInstallOption;
  readonly emphasized: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [installing, setInstalling] = useState(false);

  const handleInstall = async () => {
    setInstalling(true);
    try {
      await dispatch({ kind: "tools.install", toolId: tool.id, method: method.kind });
    } finally {
      setInstalling(false);
    }
  };

  let label = t("settings.hostCliInstallButton");
  if (tool.id === "agy") label = t("settings.hostCliInstallSandboxAgy");
  if (installing) label = t("settings.hostCliInstalling");

  let variant: "default" | "outline" = "outline";
  if (emphasized) variant = "default";

  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      data-testid={`solir-tool-install-${tool.id}`}
      className="h-6 px-2 text-[11px]"
      disabled={installing}
      onClick={() => void handleInstall()}
    >
      <Sparkles className="mr-1 size-3" />
      {label}
    </Button>
  );
}

export function RuntimeSourceSwitcher({
  tool,
  candidates,
}: {
  readonly tool: ToolEntrySummary;
  readonly candidates: readonly ToolRuntimeCandidateSummary[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  const firstCandidate = candidates[0];
  if (!firstCandidate) return null;
  if (candidates.length === 1 && !tool.customPath) return null;

  let currentVal = AUTO_RUNTIME_CHOICE;
  if (tool.customPath && candidates.some((c) => c.binaryPath === tool.customPath)) {
    currentVal = tool.customPath;
  }
  const preferredAuto = candidates.find((c) => c.source !== "custom_path") ?? firstCandidate;
  const autoWinner = resolveCandidateDisplay(preferredAuto);

  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2">
      <span className="text-[11px] text-muted-foreground">
        {t("settings.hostCliSwitchRuntime")}
      </span>
      <Select
        value={currentVal}
        onValueChange={(next) => {
          let customPath = next;
          if (next === AUTO_RUNTIME_CHOICE) customPath = "";
          void dispatch({ kind: "tools.setPath", toolId: tool.id, customPath });
        }}
      >
        <SelectTrigger
          data-testid={`solir-tool-runtime-select-${tool.id}`}
          aria-label={`${tool.name} runtime source`}
          className="h-7 w-72 text-[11px] [&>span]:truncate"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AUTO_RUNTIME_CHOICE}>
            {t("settings.hostCliSourceAuto")} · {autoWinner}
          </SelectItem>
          {candidates.map((cand) => (
            <SelectItem key={cand.binaryPath} value={cand.binaryPath}>
              {resolveCandidateDisplay(cand)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
