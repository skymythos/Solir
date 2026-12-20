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
    swiftFile: "apps/desktop/src-tauri/src/lib.rs",
    webPopupOrSurface: "Responsive 3-column + Radix Dialog mobile drawers",
    swiftNativeSurface: "Tauri 2 WebviewWindow shell with native overlay titlebar",
  },
  {
    id: "liquid-glass-surface",
    layer: 1,
    webFile: "packages/ui-react/src/primitives/LiquidGlassSurface.tsx",
    swiftFile: "apps/desktop/native/macos-glass/SolirMacGlassBacking.swift",
    webPopupOrSurface: "Behind-DOM native glass regions via solirDesktopBridge",
    swiftNativeSurface: "NSGlassEffectView static C-ABI linked into Tauri 2 host",
  },
  {
    id: "top-glass-bar",
    layer: 1,
    webFile: "packages/ui-react/src/components/TopGlassBar.tsx",
    swiftFile: "apps/desktop/src-tauri/src/macos_glass.rs",
    webPopupOrSurface: "Radix Popover + Radix DropdownMenu + Radix Tooltip",
    swiftNativeSurface: "macOS native titlebar overlay + unified Liquid Glass",
  },
  {
    id: "stream-canvas",
    layer: 0,
    webFile: "packages/ui-react/src/components/StreamBlockRow.tsx",
    swiftFile: "apps/ios/Sources/SolirIOS/SolirIOSApp.swift",
    webPopupOrSurface: "Layer 0 Solid Opaque + atomic useBlock(blockId)",
    swiftNativeSurface: "iOS WKWebView hosting shared canvas via single solirBridge",
  },
  {
    id: "embedded-browser",
    layer: 0,
    webFile: "packages/stave/src/controllers/browserSlotParsers.ts",
    swiftFile: "apps/desktop/src-tauri/src/browser.rs",
    webPopupOrSurface: "Embedded browser slot via solirDesktopBridge",
    swiftNativeSurface: "Tauri 2 Window::add_child child Webview with SSRF guardrails",
  },
  {
    id: "desktop-delight",
    layer: 1,
    webFile: "packages/ui-react/src/components/ComposerDictationPopover.tsx",
    swiftFile: "apps/desktop/src-tauri/src/delight.rs",
    webPopupOrSurface: "Detached tabs, mini overlay, dictation, and appshot popover",
    swiftNativeSurface: "Tauri 2 secondary windows and solir-speech helper",
  },
];
