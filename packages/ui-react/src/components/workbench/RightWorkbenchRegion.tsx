import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { PanelResizeHandle } from "../PanelResizeHandle";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { WorkbenchPanel } from "./WorkbenchPanel";

export function RightWorkbenchRegion() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);
  const width = useSlice((s) => s.workbenchWidth);
  const viewportClass = useSlice((s) => s.capabilities.viewportClass);
  if (activeTab !== "chat" || layoutMode !== "split" || !workbenchOpen) return null;
  const closePane = () => void dispatch({ kind: "ui.toggleWorkbench" });
  const body = <WorkbenchPanel />;
  const titleText = t("nav.workbench");

  if (viewportClass === "wide") {
    return (
      <aside
        data-testid="solir-right-panel"
        style={{ width, paddingTop: "var(--solir-safe-top, 0px)" }}
        className="relative h-full min-w-[320px] max-w-[64vw] overflow-hidden border-l border-border bg-card"
      >
        <PanelResizeHandle side="right" width={width} />
        <div className="h-full overflow-hidden">{body}</div>
      </aside>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) closePane();
      }}
    >
      <DialogContent
        data-workspace-pane=""
        showClose={false}
        className="left-auto right-0 top-0 h-dvh w-[min(100vw,28rem)] max-w-full translate-x-0 translate-y-0 overflow-hidden rounded-none p-0 sm:rounded-l-2xl"
      >
        <DialogTitle className="sr-only">{titleText}</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  );
}
