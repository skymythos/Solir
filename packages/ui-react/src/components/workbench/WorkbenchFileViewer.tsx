import { useSlice } from "../../primitives/StaveContext";
import { ExtensionViewer } from "./ExtensionViewer";
import { CodeLocations } from "./CodeLocations";
import { NavigationTip } from "./CodeNavigationMenu";
import { ConfirmFileClose } from "./ConfirmFileClose";
import { FileComparison } from "./FileComparison";
import { FileOverlays, FileStatus } from "./FileOverlays";
import { InlineFileAnnotationBar } from "./FileNote";
import { UnifiedAnnotationTray } from "./UnifiedAnnotationTray";
import { WorkbenchFileBody } from "./WorkbenchFileBody";
import { WorkbenchFileHeader } from "./WorkbenchFileHeader";
import { WorkbenchFileTreeBar } from "./WorkbenchFileTreeBar";
import { FindInFiles } from "./FindInFiles";
import { WorkspaceTree } from "./WorkspaceTree";
import { useFileViewer } from "./useFileViewer";

const visibleCodeLines = 6;

function findInset(m: ReturnType<typeof useFileViewer>) {
  if (!m.find.open) return;
  const { hits } = m.result;
  const hit = hits[Math.min(m.find.position, hits.length - 1)];
  if (!hit || m.code.slice(0, hit.from).split("\n", visibleCodeLines + 1).length > visibleCodeLines)
    return;
  if (m.find.replace) return 96;
  return 60;
}

function DocumentPane() {
  const m = useFileViewer();
  return (
    <div
      data-testid="solir-code-viewer"
      ref={m.keys}
      className="@container flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <WorkbenchFileHeader m={m} />
      {!m.extension.view && (
        <>
          <FileStatus m={m} />
          <FileComparison m={m} />
        </>
      )}
      <div className="relative flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col" ref={m.extension.attach}>
          {m.extension.view && (
            <ExtensionViewer
              key={m.file.requestId}
              model={m.extension}
              viewer={m.extension.view}
              path={m.hostPath}
            />
          )}
          {!m.extension.view && (
            <>
              <div className="flex min-h-0 flex-1" style={{ paddingTop: findInset(m) }}>
                <WorkbenchFileBody m={m} />
              </div>
              <FileOverlays m={m} />
              <CodeLocations m={m} />
              <NavigationTip nav={m.navigation} />
              {m.path && m.comment && <InlineFileAnnotationBar m={m} selection={m.comment} />}
            </>
          )}
        </div>
        {m.tree && (
          <WorkspaceTree
            searchFiles={m.projectSearch.show}
            path={m.path}
            diffs={m.diffs}
            onSelect={m.load}
          >
            {m.writable && (
              <WorkbenchFileTreeBar
                key={m.path}
                projectId={m.projectId}
                selectedFilePath={m.path || null}
              />
            )}
          </WorkspaceTree>
        )}
      </div>
      <UnifiedAnnotationTray />
      <FindInFiles model={m.projectSearch} />
      <ConfirmFileClose m={m} />
    </div>
  );
}

export function WorkbenchFileViewer() {
  const id = useSlice((s) => s.activeWorkspaceTabId);
  return <DocumentPane key={id} />;
}
