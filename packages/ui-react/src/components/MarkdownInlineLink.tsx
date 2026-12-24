import { FilePathLabel } from "./FilePathLabel";
import { createContext, useContext, type ReactNode } from "react";
import { useI18n, type TranslateFn } from "../i18n";
import { openTurn } from "./workbench/turnTab";
import type { WorkspaceProject, StreamBlock } from "@solir/protocol";
import type { StaveObjectGraph } from "@solir/stave";
import type { MarkdownLinkTarget } from "../lib/markdownInline";
import { useOptionalStaveGraph } from "../primitives/StaveContext";
import { ThreadShortcutButton } from "./ThreadShortcutButton";

export const MarkdownTurn = createContext<StreamBlock["meta"]>(undefined);
function formatPathTooltip(path: string, lineRef: string | undefined): string {
  if (!lineRef) return path;
  return `${path}#${lineRef}`;
}

function findActiveProject(
  projects: readonly WorkspaceProject[],
  activeProjectId: string | null
): WorkspaceProject | undefined {
  if (!activeProjectId) return undefined;
  return projects.find((p) => p.id === activeProjectId);
}

function resolveProjectRelativePath(
  proj: WorkspaceProject | undefined,
  worktreePath: string | undefined,
  target: Extract<MarkdownLinkTarget, { kind: "file" | "relative" }>
): string | null {
  if (target.kind === "relative") {
    return target.path.replace(/^\.\//, "");
  }
  if (!proj) return null;
  const bases = [worktreePath || proj.dir].filter((d) => d.trim().length > 0);
  for (const rawBase of bases) {
    const cleanBase = rawBase.replace(/\/+$/, "");
    if (target.path.startsWith(`${cleanBase}/`)) {
      return target.path.slice(cleanBase.length + 1);
    }
  }
  return null;
}

function parseLineNumber(lineRef: string | undefined): number | undefined {
  if (!lineRef) return undefined;
  const match = /^L?(\d+)/i.exec(lineRef.trim());
  if (!match || !match[1]) return undefined;
  const num = Number.parseInt(match[1], 10);
  if (!Number.isFinite(num) || num < 1) return undefined;
  return num;
}

export function openFileTargetInWorkbench(
  graph: StaveObjectGraph | null,
  target: Extract<MarkdownLinkTarget, { kind: "file" | "relative" }>,
  t: TranslateFn,
  message?: StreamBlock["meta"]
): void {
  if (!graph) return;
  const st = graph.getState();
  const activeProj = findActiveProject(st.projects, st.activeProjectId);
  const { turnId, sourceSessionId } = message ?? {};
  const origin = sourceSessionId ?? st.activeSessionId;
  const worktree = st.sessions.find(
    (s) => s.id === origin && s.projectId === st.activeProjectId
  )?.worktreePath;
  const relPath = resolveProjectRelativePath(activeProj, worktree, target);
  if (!activeProj || !relPath) return;
  const line = parseLineNumber(target.lineRef);
  if (turnId && (worktree || sourceSessionId))
    return openTurn(
      graph.dispatcher.dispatch,
      t,
      { sessionId: st.activeSessionId, id: turnId, side: "after", line },
      { path: relPath }
    );
  void graph.dispatcher.dispatch({
    kind: "project.readFile",
    projectId: activeProj.id,
    path: relPath,
    line,
  });
}

const FILE_LINK_BTN_CLASS =
  "inline max-w-full cursor-pointer rounded-md bg-foreground/[0.055] px-1.5 text-left font-sans font-medium text-foreground [overflow-wrap:anywhere] transition-colors hover:bg-foreground/[0.1] hover:underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

function getPathLabel(path: string, label: string | undefined, lineRef: string | undefined) {
  if (!label) return null;
  const anchor = /[:#](L?\d+(?:-L?\d+)?)$/i.exec(label);
  let labelPath = label;
  if (anchor && anchor[1]?.replace(/L/gi, "") === lineRef?.replace(/L/gi, "")) {
    labelPath = label.slice(0, anchor.index);
  }
  const normalizedLabel = labelPath.replace(/^file:\/\//, "").replace(/^\.\//, "");
  const normalizedPath = path.replace(/^\.\//, "");
  if (normalizedLabel !== normalizedPath && !normalizedPath.endsWith(`/${normalizedLabel}`)) {
    return null;
  }
  return labelPath;
}

function LineReference({ lineRef }: { lineRef: string | undefined }) {
  if (!lineRef) return null;
  return (
    <span className="inline-block max-w-full shrink-0 font-mono text-[0.85em] font-medium tabular-nums text-muted-foreground [overflow-wrap:anywhere]">
      :{lineRef.replace(/^(\d)/, "L$1")}
    </span>
  );
}

function FileLinkLabel({
  path,
  label,
  lineRef,
  children,
}: {
  path: string;
  label: string | undefined;
  lineRef?: string | undefined;
  children: ReactNode;
}) {
  const pathLabel = getPathLabel(path, label, lineRef);
  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline align-baseline">
      {pathLabel && (
        <span className="flex min-w-0 font-mono text-[0.9em]">
          <FilePathLabel path={pathLabel} />
        </span>
      )}
      {!pathLabel && <span className="min-w-0">{children}</span>}
      <LineReference lineRef={lineRef} />
    </span>
  );
}

export function MarkdownInlineLink({
  target,
  label,
  children,
}: {
  target: MarkdownLinkTarget;
  label?: string;
  children: ReactNode;
}) {
  const graph = useOptionalStaveGraph();
  const message = useContext(MarkdownTurn);
  const { t } = useI18n();

  if (target.kind === "external") {
    return (
      <a
        href={target.url}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-primary underline decoration-primary/40 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-primary focus-visible:rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        {children}
      </a>
    );
  }

  if (target.kind === "thread") {
    return (
      <ThreadShortcutButton sessionId={target.sessionId} blockId={target.blockId}>
        {children}
      </ThreadShortcutButton>
    );
  }

  if (target.kind === "conversation") {
    return <ThreadShortcutButton sessionId={target.id}>{children}</ThreadShortcutButton>;
  }

  if (target.kind === "artifact") {
    const handleOpenArtifact = () => {
      void graph?.dispatcher.dispatch({ kind: "nav.openProjectOverview", section: "artifacts" });
    };
    return (
      <button
        type="button"
        title={target.relPath}
        onClick={handleOpenArtifact}
        className={FILE_LINK_BTN_CLASS}
      >
        <FileLinkLabel path={target.relPath} label={label}>
          {children}
        </FileLinkLabel>
      </button>
    );
  }

  const tooltip = formatPathTooltip(target.path, target.lineRef);
  return (
    <button
      type="button"
      title={tooltip}
      onClick={() => openFileTargetInWorkbench(graph, target, t, message)}
      className={FILE_LINK_BTN_CLASS}
    >
      <FileLinkLabel path={target.path} label={label} lineRef={target.lineRef}>
        {children}
      </FileLinkLabel>
    </button>
  );
}
