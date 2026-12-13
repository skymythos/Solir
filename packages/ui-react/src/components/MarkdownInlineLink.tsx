import type { ReactNode } from "react";
import type { WorkspaceProject } from "@solir/protocol";
import type { StaveObjectGraph } from "@solir/stave";
import type { MarkdownLinkTarget } from "../lib/markdownInline";
import { useOptionalStaveGraph } from "../primitives/StaveContext";
import { ThreadShortcutButton } from "./ThreadShortcutButton";
import { setProjectOverviewSection } from "./workspace/projectViewMode";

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
  target: Extract<MarkdownLinkTarget, { kind: "file" | "relative" }>
): string | null {
  if (target.kind === "relative") {
    return target.path.replace(/^\.\//, "");
  }
  if (!proj) return null;
  const bases = [proj.dir, ...(proj.dirs ?? [])].filter((d) => d.trim().length > 0);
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

function openFileTargetInWorkbench(
  graph: StaveObjectGraph | null,
  target: Extract<MarkdownLinkTarget, { kind: "file" | "relative" }>
): void {
  if (!graph) return;
  const st = graph.getState();
  const activeProj = findActiveProject(st.projects, st.activeProjectId);
  const relPath = resolveProjectRelativePath(activeProj, target);
  if (!activeProj || !relPath) return;
  if (!st.workbenchOpen) {
    void graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench", tab: "files" });
  } else {
    void graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
  }
  void graph.dispatcher.dispatch({
    kind: "project.readFile",
    projectId: activeProj.id,
    path: relPath,
    line: parseLineNumber(target.lineRef),
  });
}

const FILE_LINK_BTN_CLASS =
  "inline cursor-pointer rounded bg-secondary/75 px-1 py-0.5 text-left font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-secondary hover:decoration-primary";

export function MarkdownInlineLink({
  target,
  children,
}: {
  target: MarkdownLinkTarget;
  children: ReactNode;
}) {
  const graph = useOptionalStaveGraph();

  if (target.kind === "external") {
    return (
      <a
        href={target.url}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
      >
        {children}
      </a>
    );
  }

  if (target.kind === "thread") {
    return <ThreadShortcutButton sessionId={target.sessionId}>{children}</ThreadShortcutButton>;
  }

  if (target.kind === "conversation") {
    return <ThreadShortcutButton sessionId={target.id}>{children}</ThreadShortcutButton>;
  }

  if (target.kind === "artifact") {
    const handleOpenArtifact = () => {
      if (graph) setProjectOverviewSection("artifacts");
    };
    return (
      <button
        type="button"
        title={target.relPath}
        onClick={handleOpenArtifact}
        className={FILE_LINK_BTN_CLASS}
      >
        {children}
      </button>
    );
  }

  const tooltip = formatPathTooltip(target.path, target.lineRef);
  return (
    <button
      type="button"
      title={tooltip}
      onClick={() => openFileTargetInWorkbench(graph, target)}
      className={FILE_LINK_BTN_CLASS}
    >
      {children}
    </button>
  );
}
