import { ToolImportAction } from "./ToolImportAction";
import { ManualToolPath } from "./ManualToolPath";
import { useRuntimeIds } from "../../ThreadControls";
import { useState } from "react";
import { RefreshCw, Terminal, UserPlus } from "lucide-react";
import type { ToolEntrySummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { CliBrandIcon } from "../../CliBrandIcon";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/primitives";
import {
  IMPORTABLE_AUTH_TOOLS,
  RuntimeSourceSwitcher,
  SandboxOtherAccountBox,
  ToolInstallAction,
  ToolUpdateControls,
  collectSwitchableCandidates,
  pickPreferredInstallMethod,
  resolveActiveOriginBadge,
  resolveActiveProfileHome,
} from "../../HostCliDiscoveryParts";

function ToolStatusBadge({ tool }: { readonly tool: ToolEntrySummary }) {
  const { t } = useI18n();

  if (tool.installed) {
    return (
      <span className="rounded border border-[var(--ok)]/30 bg-[var(--ok)]/10 px-1.5 py-0.5 text-[10px] font-medium text-[var(--ok)]">
        {t("settings.hostCliDetected")}
      </span>
    );
  }
  if (tool.source === "desktop_bridge") {
    return (
      <span
        data-testid={`solir-tool-bridge-badge-${tool.id}`}
        className="rounded border border-[var(--warn)]/35 bg-[var(--warn)]/12 px-1.5 py-0.5 text-[10px] font-medium text-[var(--warn)]"
      >
        {t("settings.hostCliDesktopBridgeBadge")}
      </span>
    );
  }
  return (
    <span className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
      {t("settings.hostCliMissing")}
    </span>
  );
}

function ToolStatusRowActions({
  tool,
  profileId,
  onToggleOther,
}: {
  readonly tool: ToolEntrySummary;
  readonly profileId: string;
  readonly onToggleOther: () => void;
}) {
  const { t } = useI18n();
  const canImport =
    (tool.installed || tool.source === "desktop_bridge") && IMPORTABLE_AUTH_TOOLS.has(tool.id);
  const canLoginOther = tool.installed && Boolean(tool.loginHint);
  const installMethod = pickPreferredInstallMethod(tool);
  const showInstall = !tool.installed && Boolean(installMethod);

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      {tool.authenticated && (
        <span className="rounded border border-[var(--ok)]/30 bg-[var(--ok)]/10 px-1.5 py-0.5 text-[10px] font-medium text-[var(--ok)]">
          {t("settings.hostCliAuthed")}
        </span>
      )}
      <ToolStatusBadge tool={tool} />
      <ToolUpdateControls tool={tool} />
      {showInstall && installMethod && (
        <ToolInstallAction
          tool={tool}
          method={installMethod}
          emphasized={tool.source === "desktop_bridge"}
        />
      )}
      {canImport && <ToolImportAction toolId={tool.id} profileId={profileId} />}
      {canLoginOther && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-[11px]"
          onClick={onToggleOther}
        >
          <UserPlus className="mr-1 size-3" />
          {t("settings.hostCliOtherAccountButton")}
        </Button>
      )}
    </div>
  );
}

function ToolStatusRow({
  tool,
  profileId,
  profileHome,
}: {
  readonly tool: ToolEntrySummary;
  readonly profileId: string;
  readonly profileHome: string;
}) {
  const { t } = useI18n();
  const [showOtherAccount, setShowOtherAccount] = useState(false);
  const originBadge = resolveActiveOriginBadge(tool, t);
  const switchable = collectSwitchableCandidates(tool);

  return (
    <div
      data-testid={`solir-tool-row-${tool.id}`}
      className="rounded-lg border border-border/70 bg-secondary/40 px-2.5 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CliBrandIcon cliId={tool.id} className="size-3.5 shrink-0" />
          <span className="font-medium text-foreground">{tool.name}</span>
          {originBadge && (
            <span
              data-testid={`solir-tool-origin-${tool.id}`}
              className="rounded border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
            >
              {originBadge}
            </span>
          )}
          {tool.binaryPath && (
            <span
              className="hidden max-w-[240px] truncate font-mono text-[11px] text-muted-foreground/80 md:inline"
              title={tool.binaryPath}
            >
              {tool.binaryPath}
            </span>
          )}
        </div>
        <ToolStatusRowActions
          tool={tool}
          profileId={profileId}
          onToggleOther={() => setShowOtherAccount((prev) => !prev)}
        />
      </div>

      {tool.source === "desktop_bridge" && (
        <p className="mt-1.5 mb-0 text-[11px] leading-relaxed text-muted-foreground">
          {t("settings.hostCliDesktopBridgeHint")}
        </p>
      )}

      <RuntimeSourceSwitcher tool={tool} candidates={switchable} />

      {showOtherAccount && tool.loginHint && (
        <SandboxOtherAccountBox
          key={profileHome + tool.binaryPath}
          loginHint={tool.loginHint}
          profileHome={profileHome}
          binaryPath={tool.binaryPath}
        />
      )}
    </div>
  );
}

function resolveCheckUpdatesIconClass(checking: boolean): string {
  if (checking) return "mr-1.5 size-3.5 animate-spin";
  return "mr-1.5 size-3.5";
}

function resolveCheckUpdatesLabel(checking: boolean, t: TranslateFn): string {
  if (checking) return t("settings.hostCliCheckingUpdates");
  return t("settings.hostCliCheckUpdatesButton");
}

export function HostCliDiscoveryCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const sandbox = useSlice((s) => s.sandbox);
  const allowPathScan = sandbox?.discovery.allowPathScan ?? false;
  const runtimeIds = useRuntimeIds();
  const tools = useSlice((s) => s.tools);
  const checkingUpdates = useSlice((s) => s.toolsCheckingUpdates);
  const { profileId, profileHome } = resolveActiveProfileHome(sandbox);

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Terminal className="size-4 text-primary" />
            <span className="text-xs font-semibold text-foreground">
              {t("settings.hostCliTitle")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.hostCliDesc")}</p>
        </div>
        <Switch
          aria-label={t("settings.hostCliTitle")}
          checked={allowPathScan}
          onCheckedChange={(checked) =>
            void dispatch({
              kind: "sandbox.setDiscovery",
              allowPathScan: checked,
              allowAuthCheck: checked,
            })
          }
        />
      </div>

      {!allowPathScan && (
        <p className="rounded-lg border border-border bg-secondary/50 p-2.5 text-xs text-muted-foreground">
          {t("settings.hostCliEnableHint")}
        </p>
      )}

      {allowPathScan && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={checkingUpdates}
              data-testid="solir-tools-check-updates-btn"
              onClick={() => void dispatch({ kind: "tools.checkUpdates", forceRefresh: true })}
            >
              <RefreshCw className={resolveCheckUpdatesIconClass(checkingUpdates)} />
              {resolveCheckUpdatesLabel(checkingUpdates, t)}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void dispatch({ kind: "tools.scan", includeAuthCheck: true })}
            >
              <RefreshCw className="mr-1.5 size-3.5" />
              {t("settings.hostCliScanButton")}
            </Button>
          </div>
        </div>
      )}
      {tools
        .filter((tool) => runtimeIds.includes(tool.id))
        .filter((tool) => allowPathScan || tool.installed)
        .map((tool) => (
          <ToolStatusRow
            key={tool.id}
            tool={tool}
            profileId={profileId}
            profileHome={profileHome}
          />
        ))}
      <ManualToolPath />
    </div>
  );
}
