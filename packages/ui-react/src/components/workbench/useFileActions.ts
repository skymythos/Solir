import { activeWorkspaceDir, type StaveState } from "@solir/stave";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";

function localWorkspace(s: StaveState) {
  const session = s.sessions.find((item) => item.id === s.activeSessionId);
  const project = s.projects.find((item) => item.id === s.activeProjectId);
  return (
    (session?.executionEnv ?? "local") === "local" &&
    (project?.executionEnv ?? "local") === "local" &&
    !session?.sshHostId &&
    !project?.sshHostId
  );
}
export function useFileActions(path: string) {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const projectId = useSlice((s) => s.activeProjectId) ?? undefined;
  const root = useSlice(activeWorkspaceDir);
  const local = useSlice(localWorkspace);
  const copying = useSlice((s) => Boolean(s.exportingFile));
  const canExport = !!graph.desktop.file?.saveCopy;
  let absolute = path;
  if (root) absolute = root.replace(/\/+$/, "") + "/" + path;
  const canOpen = Boolean(local && root && graph.desktop.file && !path.split("/").includes(".."));
  function showDiff() {
    void dispatch({
      kind: "workspaceTab.upsert",
      activate: true,
      tab: {
        id: "diff:" + path,
        kind: "diff",
        title: path.split("/").at(-1) ?? path,
        targetId: path,
        order: 0,
        isPreview: true,
        projectId,
      },
    });
  }
  function add() {
    const { composerDraft, sessionViewKey: viewKey } = graph.getState();
    let text = composerDraft;
    if (text && !/\s$/.test(text)) text += " ";
    void dispatch({ kind: "composer.edit", viewKey, text: text + "@" + path + " " });
  }
  return {
    absolute,
    canOpen,
    canExport,
    copying,
    showDiff,
    add,
    saveCopy: () => void dispatch({ kind: "file.saveCopy", path }),
    open: (app?: string) => void dispatch({ kind: "workspace.openInHost", path: absolute, app }),
    openFile: () => void dispatch({ kind: "project.readFile", projectId, path }),
    copy: (value: string) => void dispatch({ kind: "ui.copyText", text: value, label: path }),
  };
}
