import { useCallback, useId, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { isLocalSession, type StaveState } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ProjectMemoryPanel } from "../ui/ProjectMemoryPanel";
import { ProjectModels } from "../ui/ThreadModel";
import { CoordinationLimits, type LimitDraft } from "./CoordinationLimits";
import { CoordinationInspections } from "./CoordinationInspections";
import { CoordinationMode, ModeInheritance, ScopeButtons } from "./CoordinationMode";

type Request = StaveState["coordinationRequest"];

function projectName(project: WorkspaceProject) {
  return project.name || project.dir;
}

function projectSettings(state: StaveState, projectId: string) {
  if (!projectId) return state.coordinationDefaults;
  if (state.coordinationSettings?.projectId === projectId) return state.coordinationSettings;
}

function currentRequest(state: StaveState, projectId: string) {
  if (!projectId) return state.coordinationDefaultsRequest;
  if (state.coordinationRequest?.projectId === projectId) return state.coordinationRequest;
}

function failureText(t: TranslateFn, request: NonNullable<Request>) {
  if (request.conflict) return t("coordination.conflict");
  if (request.action === "refresh") return t("coordination.loadFailure");
  return t("coordination.missingReceipt");
}

function Status({
  request,
  dirty,
  reload,
}: {
  readonly request: Request;
  readonly dirty: boolean;
  readonly reload: () => void;
}) {
  const { t } = useI18n();
  const connected = useSlice((s) => s.connected);
  if (!connected) return <p role="alert">{t("coordination.disconnected")}</p>;
  if (!request || request.status === "pending") return <output>{t("coordination.waiting")}</output>;
  if (request.status === "failed") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="alert" className="text-destructive">
          {failureText(t, request)}
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={reload}>
          <RefreshCw aria-hidden="true" />
          {t((dirty && "coordination.reload") || "coordination.refresh")}
        </Button>
      </div>
    );
  }
  if (dirty || request.action === "refresh") return null;
  const labels = {
    save: t("coordination.saved"),
    threads: t("coordination.threadsSaved"),
    resolve: t("coordination.resolved"),
    mode: t("coordination.modeSaved"),
  };
  return <output>{labels[request.action]}</output>;
}

interface Scope {
  readonly project?: WorkspaceProject;
  readonly defaults: boolean;
  readonly setDefaults: (value: boolean) => void;
  readonly snapshot: StaveState["coordinationSettings"];
  readonly request: Request;
  readonly reload: () => void;
  readonly advanced: boolean;
  readonly toggleAdvanced: () => void;
}

function ProjectInspections({
  project,
  defaults,
  disabled,
}: {
  readonly project: WorkspaceProject;
  readonly defaults: boolean;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const projectId = project.id;
  const local = useSlice((s) => projectSettings(s, projectId));
  const request = useSlice((s) => currentRequest(s, projectId));
  const ready = request?.status === "ready";
  if (!local) return null;
  const feedback = defaults && request?.action === "resolve";
  if (!local.inspections.length && !feedback) return null;
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      {defaults && <p>{t("coordination.scope", { name: projectName(project) })}</p>}
      {feedback && (
        <Status
          request={request}
          dirty={false}
          reload={() => void dispatch({ kind: "project.coordinationRefresh", projectId })}
        />
      )}
      <CoordinationInspections snapshot={local} disabled={disabled || !ready} />
    </div>
  );
}

interface Advanced {
  readonly scope: Scope;
  readonly draft: LimitDraft;
  readonly change: (next: LimitDraft) => void;
  readonly disabled: boolean;
}

function modePending(request: Request) {
  return request?.action === "mode" && request.status === "pending";
}

function AdvancedSettings({ scope, draft, change, disabled }: Advanced) {
  const { t } = useI18n();
  const id = useId();
  const dirty = Object.keys(draft).length > 0;
  const { snapshot, request, advanced, toggleAdvanced } = scope;
  const ready = !disabled && !dirty;
  const savingMode = modePending(request);
  return (
    <div className="space-y-3 border-t border-border/70 pt-2">
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={advanced}
          aria-controls={id}
          className="-ml-2"
          disabled={dirty}
          onClick={toggleAdvanced}
        >
          <ChevronRight aria-hidden="true" className={cn(advanced && "rotate-90")} />
          {t("coordination.advanced")}
        </Button>
        {dirty && <span className="text-xs text-muted-foreground">{t("files.unsavedBadge")}</span>}
      </div>
      <div id={id} hidden={!advanced} className="space-y-3">
        {advanced && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {scope.project && (
                <ScopeButtons
                  project={scope.project}
                  defaults={scope.defaults}
                  setDefaults={scope.setDefaults}
                  disabled={dirty || request?.status === "pending"}
                />
              )}
              {ready && (
                <Button type="button" variant="ghost" size="sm" onClick={scope.reload}>
                  <RefreshCw aria-hidden="true" />
                  {t("coordination.refresh")}
                </Button>
              )}
            </div>
            <CoordinationMode snapshot={snapshot} disabled={!ready} saving={savingMode} />
            {snapshot && (
              <>
                <ModeInheritance snapshot={snapshot} disabled={!ready} />
                <CoordinationLimits
                  snapshot={snapshot}
                  draft={draft}
                  change={change}
                  disabled={disabled}
                />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SettingsScope({ scope }: { readonly scope: Scope }) {
  const connected = useSlice((s) => s.connected);
  const revision = scope.snapshot?.revision;
  const [edits, setEdits] = useState<{ revision?: string; fields: LimitDraft }>({ fields: {} });
  const draft = (edits.revision === revision && edits.fields) || {};
  const change = (fields: LimitDraft) => setEdits({ revision, fields });

  const dirty = Object.keys(draft).length > 0;
  const disabled = !connected || scope.request?.status !== "ready";
  const locked = disabled || dirty;
  return (
    <>
      {!scope.defaults && <ProjectModels locked={locked} />}
      <div className="text-xs text-muted-foreground empty:hidden">
        <Status
          request={scope.request}
          dirty={dirty}
          reload={() => {
            change({});
            scope.reload();
          }}
        />
      </div>
      {scope.project && (
        <ProjectInspections project={scope.project} defaults={scope.defaults} disabled={locked} />
      )}
      <AdvancedSettings scope={scope} draft={draft} change={change} disabled={disabled} />
    </>
  );
}

function ProjectSettings({ project }: { readonly project?: WorkspaceProject }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const connected = useSlice((s) => s.connected);
  const [defaults, setDefaults] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const projectId = (!defaults && project?.id) || "";
  const snapshot = useSlice((s) => projectSettings(s, projectId));
  const request = useSlice((s) => currentRequest(s, projectId));
  const reload = useCallback(
    () => void dispatch({ kind: "project.coordinationRefresh", projectId }),
    [dispatch, projectId]
  );
  const attach = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !connected) return;
      reload();
      if (projectId) void dispatch({ kind: "project.loadMemory", projectId });
    },
    [connected, reload, dispatch, projectId]
  );
  let name = t("coordination.global");
  if (project && !defaults) name = projectName(project);
  const scope = {
    project,
    defaults,
    setDefaults,
    snapshot,
    request,
    reload,
    advanced,
    toggleAdvanced: () => setAdvanced((open) => !open),
  };
  return (
    <section ref={attach} className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-semibold">{t("coordination.execution")}</h2>
        <p className="truncate text-xs text-muted-foreground" title={name}>
          {t("coordination.scope", { name })}
        </p>
      </header>
      {project && !defaults && <ProjectMemoryPanel key={project.id} project={project} />}
      <SettingsScope key={projectId} scope={scope} />
    </section>
  );
}

export function CoordinationSettings() {
  const project = useSlice((s) =>
    s.projects.find((p) => p.id === s.activeProjectId && isLocalSession(p))
  );
  return <ProjectSettings key={project?.id} project={project} />;
}
