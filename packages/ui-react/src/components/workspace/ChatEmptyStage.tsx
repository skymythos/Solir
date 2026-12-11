import { ArrowUpRight, FolderGit2, FolderPlus } from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { SolirLogoMark } from "../SolirLogoMark";
import { resolveStarterPrompt, STARTER_ACTIONS } from "./starterActions";

function findActiveProject(projects: readonly WorkspaceProject[], activeProjectId: string | null) {
  if (!activeProjectId) return undefined;
  return projects.find((p) => p.id === activeProjectId);
}

function resolveEmptyHeading(
  t: (key: MessageKey) => string,
  isZh: boolean,
  sessionTitle: string | undefined,
  projectName: string | undefined
): string {
  if (sessionTitle) {
    return sessionTitle;
  }
  if (!projectName) {
    return t("empty.whatBuild");
  }
  if (isZh) {
    return `${t("empty.readyInPrefix")}${projectName}`;
  }
  return `${t("empty.readyInPrefix")} ${projectName}`;
}

function WorkspaceContextPill({
  activeProject,
  activeBranch,
}: {
  activeProject?: WorkspaceProject;
  activeBranch?: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const extraDirsCount = activeProject?.dirs?.length ?? 1;
  const branchLabel = activeBranch || activeProject?.branch || "";

  return (
    <button
      type="button"
      onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
      className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border bg-card/75 px-3 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:border-border-strong hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {activeProject ? (
        <>
          <FolderGit2 className="size-3.5 text-foreground/75" />
          <span className="font-medium text-foreground">{activeProject.name}</span>
          <span className="text-border-strong">/</span>
          <span className="font-mono text-[11px]">{branchLabel}</span>
          {extraDirsCount > 1 ? (
            <span className="font-mono text-[11px]">
              · {extraDirsCount} {t("empty.dirsUnit")}
            </span>
          ) : null}
        </>
      ) : (
        <>
          <FolderPlus className="size-3.5 text-foreground/75" />
          <span className="font-medium text-foreground">{t("empty.bindWorkspace")}</span>
        </>
      )}
    </button>
  );
}

function SolirBrandMark() {
  return (
    <div className="solir-brand-badge flex size-10 items-center justify-center rounded-[12px] transition-colors duration-200">
      <SolirLogoMark className="size-5" />
    </div>
  );
}

function StarterGrid({
  projectName,
  onSelectStarter,
}: {
  projectName?: string;
  onSelectStarter: (prompt: string) => void;
}) {
  const { t } = useI18n();

  return (
    <div className="mt-7 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
      {STARTER_ACTIONS.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectStarter(resolveStarterPrompt(item, t, projectName))}
            className="group flex cursor-pointer items-start gap-3 rounded-xl border border-border/85 bg-card/60 px-3.5 py-3 text-left transition-colors duration-150 hover:border-border-strong hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-secondary/75 text-foreground/80">
              <Icon className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-foreground">
                <span>{t(item.titleKey)}</span>
                <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-80" />
              </span>
              <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
                {t(item.descKey)}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ShortcutHintStrip() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
      <button
        type="button"
        onClick={() => void dispatch({ kind: "ui.setSpotlight", open: true })}
        className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <kbd className="rounded border border-border/80 bg-card/70 px-1.5 py-0.5 font-mono text-[10px]">
          ⌘K
        </kbd>
        <span>{t("empty.cmdPalette")}</span>
      </button>
      <span className="inline-flex items-center gap-1.5">
        <kbd className="rounded border border-border/80 bg-card/70 px-1.5 py-0.5 font-mono text-[10px]">
          {t("empty.enterKey")}
        </kbd>
        <span>{t("empty.sendKey")}</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <kbd className="rounded border border-border/80 bg-card/70 px-1.5 py-0.5 font-mono text-[10px]">
          {t("empty.shiftEnterKey")}
        </kbd>
        <span>{t("empty.newlineKey")}</span>
      </span>
    </div>
  );
}

function EmptyStageHero({
  heading,
  engineLabel,
  modelLabel,
  runtimeMode,
  localFirstText,
}: {
  heading: string;
  engineLabel: string;
  modelLabel: string;
  runtimeMode: string;
  localFirstText: string;
}) {
  return (
    <div className="mt-5 flex flex-col items-center">
      <SolirBrandMark />
      <h1 className="mt-3.5 font-sans text-[22px] font-semibold tracking-[-0.02em] text-foreground">
        {heading}
      </h1>
      <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
        <span
          className="size-1.5 rounded-full"
          style={{
            backgroundColor: runtimeMode === "live" ? "var(--ok)" : "var(--warn)",
          }}
          aria-hidden="true"
        />
        <span>{engineLabel}</span>
        {modelLabel ? (
          <>
            <span className="text-border-strong">·</span>
            <span className="font-mono text-[11px]">{modelLabel}</span>
          </>
        ) : null}
        <span className="text-border-strong">·</span>
        <span>{localFirstText}</span>
      </div>
    </div>
  );
}

export function ChatEmptyStage() {
  const dispatch = useDispatch();
  const { isZh, t } = useI18n();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const sessions = useSlice((s) => s.sessions);
  const projects = useSlice((s) => s.projects);
  const clis = useSlice((s) => s.clis);
  const selectedCli = useSlice((s) => s.selectedCli);
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedEffort = useSlice((s) => s.selectedEffort);
  const runtimeMode = useSlice((s) => s.runtimeMode);

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const activeProject = findActiveProject(projects, activeProjectId);
  const activeCli = clis.find((c) => c.id === selectedCli);
  const heading = resolveEmptyHeading(t, isZh, activeSession?.title, activeProject?.name);

  const dispatchStarter = (prompt: string) => {
    void dispatch({
      kind: "chat.send",
      sessionId: activeSessionId,
      prompt,
      cli: selectedCli,
      model: selectedModel || undefined,
      effort: selectedEffort || undefined,
      idempotencyKey: `starter-${Date.now()}`,
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-8 sm:px-8">
      <div className="mx-auto my-auto flex w-full max-w-[540px] flex-col items-center text-center">
        <WorkspaceContextPill activeProject={activeProject} activeBranch={activeSession?.branch} />
        <EmptyStageHero
          heading={heading}
          engineLabel={activeCli?.name ?? selectedCli}
          modelLabel={selectedModel || activeCli?.defaultModel || ""}
          runtimeMode={runtimeMode}
          localFirstText={t("empty.localFirst")}
        />
        <StarterGrid projectName={activeProject?.name} onSelectStarter={dispatchStarter} />
        <ShortcutHintStrip />
      </div>
    </div>
  );
}
