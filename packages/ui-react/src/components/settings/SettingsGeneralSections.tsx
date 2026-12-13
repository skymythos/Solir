import { ShieldCheck } from "lucide-react";
import type { ConversationDetailMode, SandboxState } from "@solir/protocol";
import type { ThemePreference } from "@solir/native-spec";
import type { LocalePreference } from "@solir/i18n";
import { useI18n, type MessageKey, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ComputerUseSettingsCard } from "./ComputerUseSettingsCard";
import { HostCliDiscoveryCard } from "./HostCliDiscoveryCard";
import { RemoteSshSettingsCard } from "./RemoteSshSettingsCard";

const THEME_BUTTONS: ReadonlyArray<{ readonly id: ThemePreference; readonly key: MessageKey }> = [
  { id: "system", key: "theme.system" },
  { id: "light", key: "theme.light" },
  { id: "dark", key: "theme.dark" },
];

const LOCALE_BUTTONS: ReadonlyArray<{ readonly id: LocalePreference; readonly key: MessageKey }> = [
  { id: "system", key: "theme.system" },
  { id: "en-US", key: "settings.langEn" },
  { id: "zh-CN", key: "settings.langZh" },
];

const DETAIL_MODE_BUTTONS: ReadonlyArray<{
  readonly id: ConversationDetailMode;
  readonly key: MessageKey;
}> = [
  { id: "STEPS_COMMANDS", key: "settings.detailModeCommands" },
  { id: "STEPS_PROSE", key: "settings.detailModeProse" },
];

function segmentClass(active: boolean): string {
  if (active) {
    return "bg-card text-foreground font-medium shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
}

function formatSandboxDriver(sandbox: SandboxState | null, t: TranslateFn): string {
  if (sandbox?.driver === "microvm_reserved") {
    return t("settings.isolationDriverMicroVm");
  }
  return t("settings.isolationDriverNative");
}

function formatDiscoveryPosture(sandbox: SandboxState | null, t: TranslateFn): string {
  const optedIn = Boolean(sandbox?.discovery.allowPathScan || sandbox?.discovery.allowAuthCheck);
  if (optedIn) return t("settings.isolationDiscoveryOn");
  return t("settings.isolationDiscoveryOff");
}

function DetailModeSettingRow({
  mode,
  t,
  onSelect,
}: {
  readonly mode: ConversationDetailMode;
  readonly t: TranslateFn;
  readonly onSelect: (next: ConversationDetailMode) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
      <div className="text-[13px] font-medium text-foreground">{t("settings.detailModeLabel")}</div>
      <fieldset
        aria-label={t("settings.detailModeLabel")}
        className="inline-grid grid-cols-2 rounded-xl border-0 bg-foreground/[0.055] p-0.5"
      >
        {DETAIL_MODE_BUTTONS.map((item) => {
          const active = mode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(item.id)}
              className={cn(
                "cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] transition-[background-color,color] duration-150",
                segmentClass(active)
              )}
            >
              {t(item.key)}
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}

export function AppearanceSettingsSection() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const themePreference = useSlice((s) => s.themePreference);
  const localePreference = useSlice((s) => s.localePreference);
  const conversationDetailMode = useSlice((s) => s.conversationDetailMode);

  return (
    <div className="space-y-4">
      <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
        {t("settings.tabAppearance")}
      </h2>
      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="text-[13px] font-medium text-foreground">
            {t("settings.languageLabel")}
          </div>
          <fieldset
            aria-label={t("settings.languageLabel")}
            className="inline-grid grid-cols-3 rounded-xl border-0 bg-foreground/[0.055] p-0.5"
          >
            {LOCALE_BUTTONS.map((item) => {
              const active = localePreference === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void dispatch({ kind: "ui.setLocale", preference: item.id })}
                  className={cn(
                    "cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] transition-[background-color,color] duration-150",
                    segmentClass(active)
                  )}
                >
                  {t(item.key)}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="text-[13px] font-medium text-foreground">{t("settings.themeLabel")}</div>
          <fieldset
            aria-label={t("settings.themeLabel")}
            className="inline-grid grid-cols-3 rounded-xl border-0 bg-foreground/[0.055] p-0.5"
          >
            {THEME_BUTTONS.map((item) => {
              const active = themePreference === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void dispatch({ kind: "ui.setTheme", preference: item.id })}
                  className={cn(
                    "cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] transition-[background-color,color] duration-150",
                    segmentClass(active)
                  )}
                >
                  {t(item.key)}
                </button>
              );
            })}
          </fieldset>
        </div>

        <DetailModeSettingRow
          mode={conversationDetailMode}
          t={t}
          onSelect={(mode) => void dispatch({ kind: "ui.setConversationDetailMode", mode })}
        />
      </div>
      <p className="px-1 text-xs text-muted-foreground">{t("settings.glassInfo")}</p>
    </div>
  );
}

export function IsolationSettingsSection() {
  const { t } = useI18n();
  const sandbox = useSlice((s) => s.sandbox);
  const driverLabel = formatSandboxDriver(sandbox, t);
  const rootPath = sandbox?.rootPath || "~/.solir/runs/";
  const protectedCount = sandbox?.protectedPaths.length ?? 0;
  const discoveryLabel = formatDiscoveryPosture(sandbox, t);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("settings.isolationTitle")}
          </h2>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ok)]">
            <ShieldCheck className="size-3.5" />
            <span>{t("settings.isolationEnforcedBadge")}</span>
          </span>
        </div>
        <p className="text-[13px] text-muted-foreground">{t("settings.isolationDesc")}</p>
      </div>

      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85 text-[13px]">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("settings.isolationDriverLabel")}</span>
          <span className="text-foreground">{driverLabel}</span>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("settings.isolationRootLabel")}</span>
          <span className="truncate font-mono text-xs text-foreground/85" title={rootPath}>
            {rootPath}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("settings.isolationProtectedLabel")}</span>
          <span className="tabular-nums text-foreground">{protectedCount}</span>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("settings.isolationDiscoveryLabel")}</span>
          <span className="text-foreground">{discoveryLabel}</span>
        </div>
      </div>

      <p className="px-1 text-xs text-muted-foreground">
        {`${t("settings.isolationVerified")} · ${t("maas.isolationHomesNote")}`}
      </p>

      <HostCliDiscoveryCard />
      <ComputerUseSettingsCard />
    </div>
  );
}

function formatConnectionMode(byoRelayUrl: string, t: TranslateFn): string {
  if (byoRelayUrl.trim()) return t("p2p.enabled");
  return t("p2p.none");
}

export function P2PSettingsSection() {
  const { t } = useI18n();
  const p2p = useSlice((s) => s.p2p);

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {t("settings.tabP2P")}
        </h2>
        <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85 text-[13px]">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-muted-foreground">{t("p2p.transport")}</span>
            <span className="text-foreground">{formatConnectionMode(p2p.byoRelayUrl, t)}</span>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-muted-foreground">{t("p2p.handshake")}</span>
            <span className="text-foreground">{t("p2p.encrypted")}</span>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-muted-foreground">{t("settings.selfHostedRelay")}</span>
            <span className="text-foreground">{p2p.byoRelayUrl || t("settings.directLan")}</span>
          </div>
        </div>
      </div>
      <RemoteSshSettingsCard />
    </div>
  );
}
