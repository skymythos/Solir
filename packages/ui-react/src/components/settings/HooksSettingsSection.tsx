import { FlaskConical, RefreshCw, ShieldAlert, Webhook } from "lucide-react";
import type { HookEntryItem, HookTestResultItem, HookTrustStatusName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const HOOK_TRUST_BADGE: Readonly<
  Record<HookTrustStatusName, { readonly variant: BadgeVariant; readonly labelKey: MessageKey }>
> = {
  managed: { variant: "default", labelKey: "hooks.statusManaged" },
  trusted: { variant: "ok", labelKey: "hooks.statusTrusted" },
  untrusted: { variant: "warn", labelKey: "hooks.statusUntrusted" },
  modified: { variant: "destructive", labelKey: "hooks.statusModified" },
};

function formatHookCommand(command: string, args: readonly string[]): string {
  if (args.length === 0) return command;
  return `${command} ${args.join(" ")}`;
}

function formatSnippet(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 240) return trimmed;
  return `${trimmed.slice(0, 240)}…`;
}

function resolveExitVariant(exitCode: number): BadgeVariant {
  if (exitCode === 0) return "ok";
  return "destructive";
}

function OutputPre(props: { readonly text: string; readonly tone: string }) {
  if (!props.text) return null;
  const cls = `overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] ${props.tone}`;
  return <pre className={cls}>{props.text}</pre>;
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
        className="space-y-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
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
      className="space-y-1.5 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={resolveExitVariant(result.exitCode)}>
          {`${t("hooks.testExitPrefix")} ${result.exitCode}`}
        </Badge>
        {result.durationMs > 0 && (
          <span className="font-mono text-[10.5px] text-muted-foreground">
            {result.durationMs}ms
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
  if (props.trustStatus === "trusted") {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => props.onUpdateTrust(false)}
        className="h-7 px-2.5 text-[11px] text-destructive hover:text-destructive"
      >
        {t("hooks.revokeAction")}
      </Button>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => props.onUpdateTrust(true)}
      className="h-7 px-2.5 text-[11px]"
    >
      {t("hooks.trustAction")}
    </Button>
  );
}

function HookCard(props: {
  readonly hook: HookEntryItem;
  readonly projectId: string | undefined;
  readonly testResult: HookTestResultItem | undefined;
}) {
  const { hook, projectId, testResult } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const trustMeta = HOOK_TRUST_BADGE[hook.trustStatus];
  const shortSha = hook.contentSha256.slice(0, 12);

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
    <div
      data-testid={`solir-hook-card-${hook.id}`}
      className="space-y-2.5 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate font-sans text-sm font-semibold text-foreground">
            {hook.name}
          </span>
          <Badge variant="secondary">{hook.event}</Badge>
          {hook.matcher && <Badge variant="outline">{hook.matcher}</Badge>}
        </div>
        <Badge variant={trustMeta.variant}>{t(trustMeta.labelKey)}</Badge>
      </div>
      <code className="block overflow-x-auto rounded-lg border border-border/70 bg-secondary/35 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
        {formatHookCommand(hook.command, hook.args)}
      </code>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
          {hook.sourcePath && <span className="truncate">{hook.sourcePath}</span>}
          {shortSha && (
            <span className="rounded bg-secondary/70 px-1.5 py-0.5 text-[10.5px]">{shortSha}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void dispatch({ kind: "hooks.test", hookId: hook.id, projectId })}
            className="h-7 px-2.5 text-[11px]"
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
    <div data-testid="solir-hooks-settings-section" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Webhook className="size-4 shrink-0 text-primary" />
            <h2 className="font-sans text-base font-semibold text-foreground">
              {t("hooks.title")}
            </h2>
          </div>
          <p className="text-xs text-muted-foreground">{t("hooks.subtitle")}</p>
          {hooksConfigPath && (
            <span
              data-testid="solir-hooks-config-path"
              className="inline-block max-w-full truncate rounded-full border border-border bg-secondary/50 px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            >
              {hooksConfigPath}
            </span>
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
      {hooks.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-card/60 p-6 text-center">
          <Webhook className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-xs text-muted-foreground">{t("hooks.empty")}</p>
        </div>
      )}
      {hooks.length > 0 && (
        <div className="space-y-2.5">
          {hooks.map((hook) => (
            <HookCard
              key={hook.id}
              hook={hook}
              projectId={projectId}
              testResult={hookTestResults[hook.id]}
            />
          ))}
        </div>
      )}
    </div>
  );
}
