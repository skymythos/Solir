export { StaveProvider, useStaveGraph, useSlice } from "./primitives/StaveContext";
export { SolirWorkspace } from "./components/shell/SolirWorkspace";
export {
  DesktopUpdateProvider,
  type DesktopUpdateHost,
  type DesktopUpdateStatus,
} from "./components/sidebar/DesktopUpdate";
export { MiniOverlayApp } from "./components/MiniOverlayApp";
export { WorkbenchTabBody } from "./components/workbench/WorkbenchTabBody";
export { resolveTabLabel } from "./lib/workbenchTools";
export { useI18n } from "./i18n";
export { WindowCloseDialog } from "./components/dialogs/WindowCloseDialog";
export { Button } from "./components/ui/button";
export { resolveWorkspaceTabCommand, type WorkspaceTabCommand } from "./lib/adeShortcuts";
export { focusedTerminalCommand } from "./primitives/terminalKeys";
