// Single-Source 1:1 Component Parity Registry:
// Maps every React Web component (@solir/ui-react, shadcn radix-nova + Radix Popups)
// 1:1 to its native macOS 27 SwiftUI shell counterpart (apps/macos/Sources/SolirMacOS).
// Verified at CI time by `scripts/check-native-spec.mjs`.

export type MaterialLayer = 0 | 1 | 2;

export interface ComponentParityEntry {
  readonly id: string;
  readonly layer: MaterialLayer;
  readonly webFile: string;
  readonly swiftFile: string;
  readonly webPopupOrSurface: string;
  readonly swiftNativeSurface: string;
}

export const COMPONENT_PARITY_REGISTRY: readonly ComponentParityEntry[] = [
  {
    id: "workspace-shell",
    layer: 0,
    webFile: "packages/ui-react/src/components/workspace/SolirWorkspace.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirMacOSApp.swift",
    webPopupOrSurface: "Responsive 3-column + Radix Dialog mobile drawers",
    swiftNativeSurface: "SolirMacOSShellView NavigationSplitView + unified macOS 27 toolbar",
  },
  {
    id: "liquid-glass-surface",
    layer: 1,
    webFile: "packages/ui-react/src/primitives/LiquidGlassSurface.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirWindowChrome.swift",
    webPopupOrSurface: "Dev/Demo ONLY: bilalgursen/liquid-glass WebGL2 (0 KB in prod)",
    swiftNativeSurface: "Native macOS 26/27 .glassEffect(.regular.tint(...).interactive())",
  },
  {
    id: "top-glass-bar",
    layer: 1,
    webFile: "packages/ui-react/src/components/TopGlassBar.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirMacOSApp.swift",
    webPopupOrSurface: "Radix Popover + Radix DropdownMenu + Radix Tooltip",
    swiftNativeSurface:
      "SolirMacOSShellView native .toolbar ToolbarItemGroup + unified Liquid Glass",
  },
  {
    id: "floating-sidebar",
    layer: 1,
    webFile: "packages/ui-react/src/components/SidebarContent.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirNativeSidebarView.swift",
    webPopupOrSurface: "Radix ContextMenu + Radix ScrollArea",
    swiftNativeSurface: "SolirNativeSidebarView native List(.sidebar) + .searchable + Review Queue",
  },
  {
    id: "stream-canvas",
    layer: 0,
    webFile: "packages/ui-react/src/components/StreamBlockRow.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirDetailWebCanvas.swift",
    webPopupOrSurface: "Layer 0 Solid Opaque + atomic useBlock(blockId)",
    swiftNativeSurface: "SolirDetailWebCanvas edge-to-edge WKWebView hosting shared canvas",
  },
  {
    id: "composer-dock",
    layer: 1,
    webFile: "packages/ui-react/src/components/ComposerDock.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirNativeComposerDock.swift",
    webPopupOrSurface: "Radix Select + Radix Popover + IME-safe Enter",
    swiftNativeSurface: "SolirNativeComposerDock optional native inline composer slot",
  },
  {
    id: "workbench-panel",
    layer: 1,
    webFile: "packages/ui-react/src/components/workbench/WorkbenchPanel.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirNativeInspectorView.swift",
    webPopupOrSurface: "Radix Tabs (Diff/Files/Approvals/P2P) + mobile Radix Dialog sheet",
    swiftNativeSurface:
      "SolirNativeInspectorView native .inspector(isPresented:) + canvas split/full workbench",
  },
  {
    id: "side-chat-drawer",
    layer: 1,
    webFile: "packages/ui-react/src/components/workbench/SideChatPanel.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirNativeComponentRegistry.swift",
    webPopupOrSurface: "Isolated scratchpad drawer + Radix ScrollArea",
    swiftNativeSurface: "Stave SolirNativeComponentRegistry sideChatOpen projection",
  },
  {
    id: "spotlight-command",
    layer: 1,
    webFile: "packages/ui-react/src/components/dialogs/SpotlightCommandDialog.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirNativeComponentRegistry.swift",
    webPopupOrSurface: "Radix Dialog (⌘K) + IME-safe Enter",
    swiftNativeSurface: "Full-window centered Web modal with native backdrop dimming",
  },
  {
    id: "approval-security-modal",
    layer: 2,
    webFile: "packages/ui-react/src/components/dialogs/ApprovalSecurityDialog.tsx",
    swiftFile: "apps/macos/Sources/SolirMacOS/SolirMacOSApp.swift",
    webPopupOrSurface: "Layer 2 Radix AlertDialog (solir-security-surface, INV-09)",
    swiftNativeSurface: "Layer 2 SolirNativeSecurityApprovalSheet (solid opaque, INV-09)",
  },
] as const;
