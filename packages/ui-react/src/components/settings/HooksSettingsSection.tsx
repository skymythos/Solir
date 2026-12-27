import { FlaskConical, RefreshCw, ShieldAlert } from "lucide-react";
import type { HookEntryItem, HookTestResultItem, HookTrustStatusName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

const detailLength = 240;
const digestLength = 12;

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

interface HookStatusMeta {
  readonly labelKey: MessageKey;
  readonly badgeVariant?: BadgeVariant;
  readonly toneClass: string;
}

const HOOK_STATUS_META: Readonly<Record<HookTrustStatusName, HookStatusMeta>> = {
  managed: { labelKey: "hooks.statusManaged", toneClass: "text-muted-foreground" },
  trusted: { labelKey: "hooks.statusTrusted", toneClass: "font-medium text-[var(--ok)]" },
  untrusted: { labelKey: "hooks.statusUntrusted", badgeVariant: "warn", toneClass: "" },
  modified: { labelKey: "hooks.statusModified", badgeVariant: "destructive", toneClass: "" },
};

function formatHookCommand(command: string, args: readonly string[]): string {
  if (args.length === 0) return command;
  return `${command} ${args.join(" ")}`;
}

function formatSnippet(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= detailLength) return trimmed;
  return `${trimmed.slice(0, detailLength)}…`;
}

function resolveExitTone(exitCode: number): string {
  if (exitCode === 0) return "text-[var(--ok)]";
  return "text-destructive";
}

function OutputPre(props: { readonly text: string; readonly tone: string }) {
  if (!props.text) return null;
  const cls = `overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] ${props.tone}`;
  return <pre className={cls}>{props.text}</pre>;
}

function HookStatusIndicator({ status }: { readonly status: HookTrustStatusName }) {
  const { t } = useI18n();
  const meta = HOOK_STATUS_META[status];
  if (meta.badgeVariant) return <Badge variant={meta.badgeVariant}>{t(meta.labelKey)}</Badge>;
  return <span className={`text-xs ${meta.toneClass}`}>{t(meta.labelKey)}</span>;
}

function HookTestResultBox({ result }: { readonly result: HookTestResultItem }) {
  const { t } = useI18n();
  const stdout = formatSnippet(result.stdout);
  const stderr = formatSnippet(result.stderr);
  const testId = `solir-hook-test-result-${result.hookId}`;

  if (result.blockedUntrusted) {
    return (
      <div
        data-testid={testId}
        className="space-y-1 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        <div className="flex items-center gap-1.5 font-medium">
          <ShieldAlert className="size-3.5 shrink-0" />
          <span>{t("hooks.blockedHint")}</span>
        </div>
        <OutputPre text={stderr} tone="opacity-90" />
      </div>
    );
  }

  return (
    <div
      data-testid={testId}
      className="space-y-1 rounded-xl bg-foreground/[0.04] px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className={`font-mono text-[11px] font-medium ${resolveExitTone(result.exitCode)}`}>
          {`${t("hooks.testExitPrefix")} ${result.exitCode}`}
        </span>
        {result.durationMs > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {`${result.durationMs}ms`}
          </span>
        )}
      </div>
      <OutputPre text={stdout} tone="text-foreground" />
      <OutputPre text={stderr} tone="text-destructive" />
    </div>
  );
}

function HookTrustActionButton(props: {
  readonly trustStatus: HookTrustStatusName;
  readonly onUpdateTrust: (trusted: boolean) => void;
}) {
  const { t } = useI18n();
  if (props.trustStatus === "managed") return null;
  const revoking = props.trustStatus === "trusted";
  let variant: "ghost" | "outline" = "outline";
  let className = "h-7 px-2.5 text-xs";
  let labelKey: MessageKey = "hooks.trustAction";
  if (revoking) {
    variant = "ghost";
    className = "h-7 px-2.5 text-xs text-destructive hover:text-destructive";
    labelKey = "hooks.revokeAction";
  }
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      onClick={() => props.onUpdateTrust(!revoking)}
      className={className}
    >
      {t(labelKey)}
    </Button>
  );
}

function HookRow(props: {
  readonly hook: HookEntryItem;
  readonly projectId: string | undefined;
  readonly testResult: HookTestResultItem | undefined;
}) {
  const { hook, projectId, testResult } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const shortSha = hook.contentSha256.slice(0, digestLength);
  const metaParts = [hook.event, hook.matcher, hook.sourcePath, shortSha].filter(Boolean);

  const updateTrust = async (trusted: boolean) => {
    await dispatch({
      kind: "governance.setTrustEntry",
      id: hook.id,
      entryKind: "lifecycle_hook",
      subjectPath: hook.sourcePath,
      contentSha256: hook.contentSha256,
      trusted,
      capabilities: [],
    });
    await dispatch({ kind: "hooks.refresh", projectId });
  };

  return (
    <div data-testid={`solir-hook-card-${hook.id}`} className="space-y-2 px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-sans text-[13px] font-medium text-foreground">
              {hook.name}
            </span>
            <HookStatusIndicator status={hook.trustStatus} />
          </div>
          <code className="block overflow-x-auto font-mono text-xs text-foreground/85">
            {formatHookCommand(hook.command, hook.args)}
          </code>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
            {metaParts.map((part, idx) => (
              <span key={part} className="inline-flex min-w-0 items-center gap-1.5">
                {idx > 0 && <span aria-hidden="true">·</span>}
                <span className="truncate">{part}</span>
              </span>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void dispatch({ kind: "hooks.test", hookId: hook.id, projectId })}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            <FlaskConical className="size-3" />
            <span>{t("hooks.testAction")}</span>
          </Button>
          <HookTrustActionButton
            trustStatus={hook.trustStatus}
            onUpdateTrust={(trusted) => void updateTrust(trusted)}
          />
        </div>
      </div>
      {testResult && <HookTestResultBox result={testResult} />}
    </div>
  );
}

export function HooksSettingsSection() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const hooks = useSlice((s) => s.hooks);
  const hooksConfigPath = useSlice((s) => s.hooksConfigPath);
  const hookTestResults = useSlice((s) => s.hookTestResults);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projectId = activeProjectId ?? undefined;

  return (
    <div data-testid="solir-hooks-settings-section" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("hooks.title")}
          </h2>
          <p className="text-[13px] text-muted-foreground">{t("hooks.subtitle")}</p>
          {hooksConfigPath && (
            <p
              data-testid="solir-hooks-config-path"
              className="m-0 truncate font-mono text-xs text-muted-foreground/80"
            >
              {hooksConfigPath}
            </p>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void dispatch({ kind: "hooks.reload", projectId })}
        >
          <RefreshCw className="size-3.5" />
          <span>{t("hooks.reload")}</span>
        </Button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {hooks.length === 0 && (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">{t("hooks.empty")}</p>
        )}
        {hooks.length > 0 && (
          <div className="divide-y divide-border/50">
            {hooks.map((hook) => (
              <HookRow
                key={hook.id}
                hook={hook}
                projectId={projectId}
                testResult={hookTestResults[hook.id]}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
