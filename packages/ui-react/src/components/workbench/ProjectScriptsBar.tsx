import { useState } from "react";
import { Loader2, Play, RefreshCw, ShieldAlert, ShieldCheck, TerminalSquare } from "lucide-react";
import type {
  ProjectConfigScriptPhase,
  ProjectConfigScriptSummary,
  ProjectConfigSummary,
  ProjectScriptRunResult,
} from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const outputPreviewLength = 220;

const PHASE_LABEL_KEYS: Readonly<Record<ProjectConfigScriptPhase, MessageKey>> = {
  setup: "scripts.phaseSetup",
  archive: "scripts.phaseArchive",
  scripts: "scripts.phaseNamed",
};

function optionalSessionId(id: string): string | undefined {
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function flattenScripts(
  config: ProjectConfigSummary | null
): readonly ProjectConfigScriptSummary[] {
  if (!config || !config.found) return [];
  return [...config.setupScripts, ...config.archiveScripts, ...config.namedScripts];
}

function resolveBlockedScriptTarget(
  lastTarget: { readonly phase: ProjectConfigScriptPhase; readonly scriptName: string } | null,
  result: ProjectScriptRunResult,
  scripts: readonly ProjectConfigScriptSummary[]
): { readonly phase: ProjectConfigScriptPhase; readonly scriptName: string } {
  if (lastTarget && lastTarget.scriptName === result.scriptName) return lastTarget;
  const matched = scripts.find((item) => item.name === result.scriptName);
  if (matched) return { phase: matched.phase, scriptName: matched.name };
  return { phase: "scripts", scriptName: result.scriptName };
}

function ScriptRunOutcome({
  result,
  busy,
  onTrustAndRun,
}: {
  readonly result: ProjectScriptRunResult;
  readonly busy: boolean;
  readonly onTrustAndRun: () => void;
}) {
  const { t } = useI18n();
  if (result.blockedUntrusted) {
    return (
      <div
        role="alert"
        data-testid="solir-script-untrusted-banner"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warn)]/40 bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] px-2.5 py-1.5 text-[11px]"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 text-foreground">
          <ShieldAlert className="size-3.5 shrink-0 text-[var(--warn)]" />
          <span className="truncate">
            {t("scripts.untrustedBlocked", { name: result.scriptName })}
          </span>
        </span>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          data-testid="solir-script-trust-run-btn"
          onClick={onTrustAndRun}
          className="h-6 shrink-0 gap-1 px-2 text-[11px]"
        >
          <ShieldCheck className="size-3" />
          <span>{t("scripts.trustAndRun")}</span>
        </Button>
      </div>
    );
  }

  const outputPreview = (result.stdout || result.stderr).trim().slice(0, outputPreviewLength);
  let exitVariant: "ok" | "destructive" = "destructive";
  if (result.exitCode === 0) exitVariant = "ok";

  return (
    <div
      data-testid="solir-script-result"
      className="space-y-1 rounded-lg border border-border bg-background/80 px-2.5 py-1.5 text-[11px]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono font-medium text-foreground">{result.scriptName}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant={exitVariant} className="px-1.5 py-0 text-[10px]">
            {t("scripts.exitCode", { code: result.exitCode })}
          </Badge>
          <span className="font-mono text-[10px] text-muted-foreground">{result.durationMs}ms</span>
        </div>
      </div>
      {outputPreview && (
        <pre className="solir-thin-scroll m-0 max-h-20 overflow-auto rounded bg-secondary/50 px-2 py-1 font-mono text-[10.5px] text-foreground/85">
          {outputPreview}
        </pre>
      )}
    </div>
  );
}

function ProjectScriptPill({
  script,
  busy,
  onRun,
}: {
  readonly script: ProjectConfigScriptSummary;
  readonly busy: boolean;
  readonly onRun: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-testid={`solir-script-pill-${script.phase}-${script.name}`}
      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/85 px-2 py-1 text-[11px]"
    >
      <Badge variant="outline" className="px-1 py-0 text-[9.5px]">
        {t(PHASE_LABEL_KEYS[script.phase])}
      </Badge>
      <span className="font-mono font-medium text-foreground">{script.name}</span>
      {script.trusted && (
        <ShieldCheck aria-label={t("scripts.trustedAria")} className="size-3 text-[var(--ok)]" />
      )}
      {!script.trusted && (
        <ShieldAlert
          aria-label={t("scripts.untrustedAria")}
          className="size-3 text-[var(--warn)]"
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid={`solir-script-run-${script.phase}-${script.name}`}
        onClick={onRun}
        className="h-5 gap-1 px-1.5 text-[10.5px]"
      >
        <Play className="size-2.5" />
        <span>{t("scripts.runAction")}</span>
      </Button>
    </div>
  );
}

export function ProjectScriptsBar() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const projectConfig = useSlice((s) => s.projectConfig);
  const scriptResult = useSlice((s) => s.projectScriptResult);
  const busy = useSlice((s) => s.projectScriptBusy);
  const [lastTarget, setLastTarget] = useState<{
    readonly phase: ProjectConfigScriptPhase;
    readonly scriptName: string;
  } | null>(null);

  if (!activeProjectId) return null;

  const sessionId = optionalSessionId(activeSessionId);
  const scripts = flattenScripts(projectConfig);

  const runScript = (
    phase: ProjectConfigScriptPhase,
    scriptName: string,
    approveTrust: boolean
  ) => {
    setLastTarget({ phase, scriptName });
    void dispatch({
      kind: "projectConfig.runScript",
      projectId: activeProjectId,
      sessionId,
      phase,
      scriptName,
      approveTrust,
    });
  };

  return (
    <div data-testid="solir-project-scripts-bar" className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
          <TerminalSquare className="size-3 text-primary" />
          <span>{t("scripts.title")}</span>
          {scripts.length > 0 && (
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
              {scripts.length}
            </Badge>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          data-testid="solir-scripts-refresh-btn"
          aria-label={t("scripts.refreshAria")}
          title={t("scripts.refreshAria")}
          onClick={() => void dispatch({ kind: "projectConfig.get", projectId: activeProjectId })}
          className="size-6"
        >
          {busy && <Loader2 className="size-3 animate-spin" />}
          {!busy && <RefreshCw className="size-3" />}
        </Button>
      </div>

      {scripts.length === 0 && (
        <div className="text-[11px] text-muted-foreground">{t("scripts.empty")}</div>
      )}

      {scripts.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {scripts.map((script) => (
            <ProjectScriptPill
              key={`${script.phase}:${script.name}`}
              script={script}
              busy={busy}
              onRun={() => runScript(script.phase, script.name, false)}
            />
          ))}
        </div>
      )}

      {scriptResult && (
        <ScriptRunOutcome
          result={scriptResult}
          busy={busy}
          onTrustAndRun={() => {
            const target = resolveBlockedScriptTarget(lastTarget, scriptResult, scripts);
            runScript(target.phase, target.scriptName, true);
          }}
        />
      )}
    </div>
  );
}
