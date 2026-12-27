import { useState } from "react";
import { ArrowUpCircle, ExternalLink } from "lucide-react";
import type { ToolEntrySummary } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch } from "../primitives/StaveContext";
import { Button } from "./ui/button";

const desktopInstallMethod = "desktop_app";

const RUNNABLE_UPGRADE_METHODS: ReadonlySet<string> = new Set([
  "sandbox",
  "homebrew",
  "npm",
  "self_update",
]);

function formatVersionTag(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.startsWith("v") || trimmed.startsWith("V")) {
    return `v${trimmed.slice(1)}`;
  }
  return `v${trimmed}`;
}

function formatToolUpdateRange(
  currentVersion: string | undefined,
  latestVersion: string | undefined
): string {
  const currentTag = formatVersionTag(currentVersion);
  const latestTag = formatVersionTag(latestVersion);
  if (currentTag && latestTag) return `${currentTag} -> ${latestTag}`;
  return latestTag || currentTag;
}

function resolveEffectiveUpgradeMethod(tool: ToolEntrySummary): string {
  const explicit = tool.upgradeMethod?.trim() ?? "";
  if (explicit) return explicit;
  if (tool.source === "desktop_app") return "desktop_app";
  if (tool.source === "sandbox") return "sandbox";
  return "";
}

function isSafeHttpsUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  return raw.startsWith("https://");
}

function ToolUpgradeButton({ toolId }: { readonly toolId: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [upgrading, setUpgrading] = useState(false);

  const handleUpgrade = async () => {
    setUpgrading(true);
    try {
      await dispatch({ kind: "tools.upgrade", toolId });
    } finally {
      setUpgrading(false);
    }
  };

  let label = t("settings.hostCliUpdateButton");
  if (upgrading) label = t("settings.hostCliUpdating");

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid={`solir-tool-upgrade-${toolId}`}
      className="h-6 px-2 text-[11px]"
      disabled={upgrading}
      onClick={() => void handleUpgrade()}
    >
      <ArrowUpCircle className="mr-1 size-3" />
      <span>{label}</span>
    </Button>
  );
}

function DesktopAppUpdateHint({ tool }: { readonly tool: ToolEntrySummary }) {
  const { t } = useI18n();
  const label = t("settings.hostCliUpdateViaDesktopApp");

  if (isSafeHttpsUrl(tool.releaseNotesUrl)) {
    return (
      <a
        href={tool.releaseNotesUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid={`solir-tool-desktop-update-hint-${tool.id}`}
        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        <span>{label}</span>
        <ExternalLink className="size-3 shrink-0" />
      </a>
    );
  }

  return (
    <span
      data-testid={`solir-tool-desktop-update-hint-${tool.id}`}
      className="text-[11px] text-muted-foreground"
    >
      {label}
    </span>
  );
}

export function ToolUpdateControls({ tool }: { readonly tool: ToolEntrySummary }) {
  if (!tool.updateAvailable) return null;
  const rangeLabel = formatToolUpdateRange(tool.version, tool.latestVersion);
  const method = resolveEffectiveUpgradeMethod(tool);
  const canRunUpgrade = RUNNABLE_UPGRADE_METHODS.has(method);
  const isDesktopApp = method === desktopInstallMethod;

  return (
    <>
      {rangeLabel && (
        <span
          data-testid={`solir-tool-update-badge-${tool.id}`}
          className="rounded border border-primary/35 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary"
        >
          {rangeLabel}
        </span>
      )}
      {canRunUpgrade && <ToolUpgradeButton toolId={tool.id} />}
      {isDesktopApp && <DesktopAppUpdateHint tool={tool} />}
    </>
  );
}
