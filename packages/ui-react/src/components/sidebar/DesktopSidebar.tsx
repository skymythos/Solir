import { useCallback } from "react";
import { attachSidebarGlass } from "../../lib/macosGlassRegions";
import { useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { PanelResizeHandle } from "../PanelResizeHandle";
import { SidebarContent } from "./SidebarContent";

export function DesktopSidebar() {
  const { setGlassRegions } = useStaveGraph().desktop;
  const attachGlass = useCallback(
    (el: HTMLElement | null) => attachSidebarGlass(el, setGlassRegions),
    [setGlassRegions]
  );
  const open = useSlice((s) => s.sidebarOpenDesktop);
  const sidebarWidth = useSlice((s) => s.sidebarWidth);
  if (!open) return null;
  return (
    <div className="hidden h-full shrink-0 lg:block">
      <aside
        ref={attachGlass}
        data-testid="solir-floating-sidebar"
        style={{ width: sidebarWidth }}
        className="solir-floating-glass-sidebar relative h-full overflow-hidden"
      >
        <SidebarContent />
        <PanelResizeHandle side="left" width={sidebarWidth} />
      </aside>
    </div>
  );
}
