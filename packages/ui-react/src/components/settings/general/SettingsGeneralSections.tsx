import { PredictionSetting } from "../../PromptPrediction";
import { RoleSettings } from "./RoleSettings";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import type { ConversationDetailMode, SandboxState } from "@solir/protocol";
import type { ThemePreference } from "@solir/native-spec";
import type { LocalePreference } from "@solir/i18n";
import { useI18n, type MessageKey, type TranslateFn } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { ComputerUseSettingsCard } from "./ComputerUseSettingsCard";
import { HostCliDiscoveryCard } from "./HostCliDiscoveryCard";
import { PqcUpdaterSettingsCard } from "./PqcUpdaterSettingsCard";
import { RemoteSshSettingsCard } from "./RemoteSshSettingsCard";
import { SandboxProfilesCard } from "./SandboxProfilesCard";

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
    return "bg-card text-foreground font-medium shadow-xs ring-1 ring-black/[0.04] dark:ring-white/[0.08]";
  }
  return "text-muted-foreground hover:text-foreground";
}

function gridColsClass(count: number): string {
  if (count === 3) return "grid-cols-3";
  return "grid-cols-2";
}

function SegmentedSettingRow<T extends string>({
  label,
  value,
  options,
  onSelect,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly id: T; readonly key: MessageKey }>;
  readonly onSelect: (next: T) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
      <div className="text-[13px] font-medium text-foreground">{label}</div>
      <fieldset
        aria-label={label}
        className={cn(
          "m-0 inline-grid min-w-0 gap-0.5 rounded-full border-0 bg-foreground/[0.055] p-1",
          gridColsClass(options.length)
        )}
      >
        {options.map((item) => {
          const active = value === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(item.id)}
              className={cn(
                "cursor-pointer whitespace-nowrap rounded-full px-3.5 py-1 text-[12.5px] leading-5 transition-[background-color,color,box-shadow] duration-150",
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

export function AppearanceSettingsSection() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const themePreference = useSlice((s) => s.themePreference);
  const localePreference = useSlice((s) => s.localePreference);
  const followUp = useSlice((s) => s.followUpQueueMode);
  const conversationDetailMode = useSlice((s) => s.conversationDetailMode);

  return (
    <div className="space-y-4">
      <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
        {t("settings.tabAppearance")}
      </h2>
      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        <SegmentedSettingRow
          label={t("settings.languageLabel")}
          value={localePreference}
          options={LOCALE_BUTTONS}
          onSelect={(preference) => void dispatch({ kind: "ui.setLocale", preference })}
        />
        <SegmentedSettingRow
          label={t("settings.themeLabel")}
          value={themePreference}
          options={THEME_BUTTONS}
          onSelect={(preference) => void dispatch({ kind: "ui.setTheme", preference })}
        />
        <SegmentedSettingRow
          label={t("settings.detailModeLabel")}
          value={conversationDetailMode}
          options={DETAIL_MODE_BUTTONS}
          onSelect={(mode) => void dispatch({ kind: "ui.setConversationDetailMode", mode })}
        />
        <SegmentedSettingRow
          label={t("settings.followUpModeLabel")}
          value={followUp}
          options={
            [
              { id: "queue", key: "queue.queue" },
              { id: "steer", key: "queue.steer" },
            ] as const
          }
          onSelect={(mode) => void dispatch({ kind: "ui.setFollowUpQueueMode", mode })}
        />
        <PredictionSetting />
      </div>
      <RoleSettings />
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

      <RepositoryAccess />
      <HostCliDiscoveryCard />
      <SandboxProfilesCard />
      <ComputerUseSettingsCard />
      <PqcUpdaterSettingsCard />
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

function RepositoryAccess() {
  const { t } = useI18n();
  const { t: label } = useTranslation(["web", "native"]);
  const actions = [
    label("native:sidebar.mergeThread"),
    label("native:workbench.mergeToMain"),
    label("native:workbench.mergeAndArchive"),
  ];
  return (
    <details className="px-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer font-medium">{t("thread.originalProtected")}</summary>
      <p className="mt-2 leading-relaxed">
        {t("thread.blockedActions", { actions: actions.join(" · ") })}
      </p>
    </details>
  );
}
