import AppKit
import SwiftUI

final class SolirMacOSAppDelegate: NSObject, NSApplicationDelegate {
    let sidecar = SolirdSidecarManager()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let initialDark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        NSApp.applicationIconImage = BrandIconRenderer.appIconImage(isDark: initialDark)
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        sidecar.stop()
    }
}

@main
struct SolirMacOSApp: App {
    @NSApplicationDelegateAdaptor(SolirMacOSAppDelegate.self) private var delegate
    @State private var registry = SolirNativeComponentRegistry()
    @State private var windowMaximize = SolirWindowMaximizeController.shared
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var inspectorPresented = false

    private var maximizeMenuTitle: String {
        if windowMaximize.isMaximized {
            return registry.i18n.t(.toolbarRestoreWindow)
        }
        return registry.i18n.t(.toolbarMaximizeWindow)
    }

    private var sidebarMenuTitle: String {
        if columnVisibility == .detailOnly {
            return registry.i18n.t(.toolbarToggleSidebar)
        }
        return registry.i18n.t(.toolbarCollapseSidebar)
    }

    var body: some Scene {
        WindowGroup("Solir") {
            SolirMacOSShellView(
                sidecar: delegate.sidecar,
                registry: registry,
                columnVisibility: $columnVisibility,
                inspectorPresented: $inspectorPresented
            )
            .frame(minWidth: 680, minHeight: 560)
        }
        .windowToolbarStyle(.unified)
        .defaultSize(width: 1380, height: 880)
        .commands {
            CommandMenu("Solir") {
                Button(registry.i18n.t(.toolbarQuickCommand)) {
                    registry.dispatchIntent(["kind": "ui.setSpotlight", "open": true])
                }
                .keyboardShortcut("k", modifiers: .command)

                Button(sidebarMenuTitle) {
                    toggleSidebarVisibility()
                }
                .keyboardShortcut("b", modifiers: .command)

                Button(registry.i18n.t(.toolbarCycleLayout)) {
                    registry.dispatchIntent(["kind": "workspace.cycleLayoutMode"])
                }
                .keyboardShortcut("b", modifiers: [.command, .shift])

                Button(registry.i18n.t(.toolbarReopenTab)) {
                    registry.dispatchIntent(["kind": "workspaceTab.undoClose"])
                }
                .keyboardShortcut("t", modifiers: [.command, .shift])

                Button(registry.i18n.t(.toolbarToggleTerminal)) {
                    toggleTerminalWorkbench()
                }
                .keyboardShortcut("j", modifiers: .command)

                Button(registry.i18n.t(.toolbarSideChat)) {
                    registry.dispatchIntent(["kind": "ui.toggleSideChat"])
                }
                .keyboardShortcut("s", modifiers: [.command, .option])

                Button(registry.i18n.t(.toolbarInspectorToggle)) {
                    inspectorPresented.toggle()
                }
                .help(registry.i18n.t(.toolbarWorkbenchTooltip))

                Divider()

                Button(registry.i18n.t(.adeModeChat)) {
                    registry.dispatchIntent(["kind": "ade.setMode", "mode": "chat"])
                }
                .keyboardShortcut("1", modifiers: .control)

                Button(registry.i18n.t(.adeModeCode)) {
                    registry.dispatchIntent(["kind": "ade.setMode", "mode": "code"])
                }
                .keyboardShortcut("2", modifiers: .control)

                Divider()

                Button(maximizeMenuTitle) {
                    windowMaximize.toggleMaximize()
                }

                Button(registry.i18n.t(.toolbarSwitchToLight)) {
                    registry.applyNativeAppearance(for: .light)
                    registry.dispatchIntent(["kind": "ui.setTheme", "preference": SolirColorScheme.light.rawValue])
                }

                Button(registry.i18n.t(.toolbarSwitchToDark)) {
                    registry.applyNativeAppearance(for: .dark)
                    registry.dispatchIntent(["kind": "ui.setTheme", "preference": SolirColorScheme.dark.rawValue])
                }
            }
        }
    }

    private func toggleSidebarVisibility() {
        withAnimation(.easeInOut(duration: 0.2)) {
            if columnVisibility == .detailOnly {
                columnVisibility = .all
            } else {
                columnVisibility = .detailOnly
            }
        }
    }

    private func toggleTerminalWorkbench() {
        if registry.projection.activeTab != "chat" {
            registry.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        if registry.projection.workbenchOpen && registry.projection.workbenchTab == "terminal" {
            registry.dispatchIntent(["kind": "ui.toggleWorkbench"])
            return
        }
        if registry.projection.workspaceLayoutMode == "chat" || registry.projection.workspaceLayoutMode == nil {
            registry.dispatchIntent(["kind": "workspace.setLayoutMode", "mode": "split"])
        }
        registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": "terminal"])
    }
}

struct SolirMacOSShellView: View {
    let sidecar: SolirdSidecarManager
    @Bindable var registry: SolirNativeComponentRegistry
    @Binding var columnVisibility: NavigationSplitViewVisibility
    @Binding var inspectorPresented: Bool
    @State private var searchText = ""
    @Environment(\.colorScheme) private var colorScheme

    private let moduleTabs: [(id: String, titleKey: SolirTextKey)] = [
        ("chat", .navChat),
        ("automation", .navAutomation),
        ("employees", .navEmployees),
        ("market", .navMarket),
    ]

    private var isDarkNow: Bool {
        switch registry.projection.themePreference {
        case .dark:
            return true
        case .light:
            return false
        case .system:
            return colorScheme == .dark
        }
    }

    private var activeApproval: SolirApprovalProjection? {
        guard let id = registry.projection.activeApprovalModalId else { return nil }
        return registry.projection.approvals.first { $0.id == id }
    }

    private var currentLayoutMode: String {
        switch registry.projection.workspaceLayoutMode {
        case "split":
            return "split"
        case "full":
            return "full"
        default:
            return "chat"
        }
    }

    private var layoutModeIcon: String {
        switch currentLayoutMode {
        case "split":
            return "rectangle.split.2x1"
        case "full":
            return "rectangle.3.group"
        default:
            return "rectangle"
        }
    }

    private var layoutModeLabel: String {
        switch currentLayoutMode {
        case "split":
            return registry.i18n.t(.toolbarLayoutSplit)
        case "full":
            return registry.i18n.t(.toolbarLayoutFull)
        default:
            return registry.i18n.t(.toolbarLayoutChat)
        }
    }

    private var moduleSelectionBinding: Binding<String> {
        Binding(
            get: {
                let tab = registry.projection.activeTab
                if moduleTabs.contains(where: { $0.id == tab }) {
                    return tab
                }
                return "chat"
            },
            set: { nextTab in
                registry.dispatchIntent(["kind": "nav.setTab", "tab": nextTab])
            }
        )
    }

    private var approvalSheetBinding: Binding<Bool> {
        Binding(
            get: { activeApproval != nil },
            set: { open in
                if !open {
                    registry.dispatchIntent(["kind": "approval.openModal", "approvalId": NSNull()])
                }
            }
        )
    }

    var body: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            SolirNativeSidebarView(registry: registry, searchText: $searchText)
        } detail: {
            SolirDetailWebCanvas(sidecar: sidecar, registry: registry)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        Picker("", selection: moduleSelectionBinding) {
                            ForEach(moduleTabs, id: \.id) { mod in
                                Text(registry.i18n.t(mod.titleKey)).tag(mod.id)
                            }
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                        .frame(maxWidth: 340)
                    }

                    ToolbarItemGroup(placement: .primaryAction) {
                        Button {
                            registry.dispatchIntent([
                                "kind": "session.create",
                                "title": registry.i18n.t(.sidebarNewChat),
                            ])
                        } label: {
                            Label(registry.i18n.t(.sidebarNewChat), systemImage: "square.and.pencil")
                        }
                        .help(registry.i18n.t(.sidebarNewChat))

                        Button {
                            registry.dispatchIntent(["kind": "workspace.cycleLayoutMode"])
                        } label: {
                            Label(layoutModeLabel, systemImage: layoutModeIcon)
                        }
                        .help("\(layoutModeLabel) · \(registry.i18n.t(.toolbarWorkbench))")

                        Button {
                            inspectorPresented.toggle()
                        } label: {
                            Label(registry.i18n.t(.toolbarInspectorToggle), systemImage: "sidebar.right")
                        }
                        .help(registry.i18n.t(.toolbarInspectorToggle))
                    }
                }
        }
        .searchable(
            text: $searchText,
            placement: .sidebar,
            prompt: Text(registry.i18n.t(.sidebarSearchPlaceholder))
        )
        .inspector(isPresented: $inspectorPresented) {
            SolirNativeInspectorView(registry: registry)
        }
        .onAppear {
            NSApp.applicationIconImage = BrandIconRenderer.appIconImage(isDark: isDarkNow)
            registry.updateCanvasSafeAreaInsets(top: 0, leading: 0, bottom: 0, trailing: 0)
        }
        .onChange(of: isDarkNow) { _, dark in
            NSApp.applicationIconImage = BrandIconRenderer.appIconImage(isDark: dark)
        }
        .sheet(isPresented: approvalSheetBinding) {
            if let item = activeApproval {
                SolirNativeSecurityApprovalSheet(approval: item, registry: registry)
            }
        }
    }
}

struct SolirNativeSecurityApprovalSheet: View {
    let approval: SolirApprovalProjection
    let registry: SolirNativeComponentRegistry
    @State private var isSubmitting = false

    private var approveButtonLabel: String {
        if isSubmitting {
            return registry.i18n.t(.approvalAwaitingSignature)
        }
        return registry.i18n.t(.approvalApproveButton)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label(registry.i18n.t(.approvalTitle), systemImage: "exclamationmark.shield.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(.red)

            Text(approval.title)
                .font(.system(size: 15, weight: .medium))

            VStack(alignment: .leading, spacing: 6) {
                LabeledContent(registry.i18n.t(.approvalActionLabel), value: approval.action)
                LabeledContent(registry.i18n.t(.approvalImpactScopeLabel), value: approval.impactScope)
                LabeledContent(registry.i18n.t(.approvalChannelLabel), value: approval.channel)
            }
            .font(.system(size: 12))
            .padding(12)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))

            Text(registry.i18n.t(.approvalDescription))
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)

            HStack {
                if approval.status != "pending" {
                    Spacer()
                    Button(registry.i18n.t(.workbenchCloseAria)) {
                        registry.dispatchIntent(["kind": "approval.openModal", "approvalId": NSNull()])
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Button(registry.i18n.t(.approvalDeferButton)) {
                        registry.dispatchIntent(["kind": "approval.openModal", "approvalId": NSNull()])
                    }
                    .buttonStyle(.bordered)
                    .disabled(isSubmitting)

                    Spacer()

                    Button(registry.i18n.t(.approvalRejectButton), role: .destructive) {
                        resolve(decision: "rejected", comment: "Rejected in native security modal")
                    }
                    .buttonStyle(.bordered)
                    .disabled(isSubmitting)

                    Button(approveButtonLabel) {
                        resolve(decision: "approved", comment: "Approved in native security modal")
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isSubmitting)
                }
            }
        }
        .padding(22)
        .frame(width: 460)
        .onChange(of: approval.id) { _, _ in
            isSubmitting = false
        }
    }

    private func resolve(decision: String, comment: String) {
        guard !isSubmitting else { return }
        isSubmitting = true
        registry.dispatchIntent([
            "kind": "approval.resolve",
            "approvalId": approval.id,
            "decision": decision,
            "actor": "macOS Native Owner",
            "comment": comment,
            "idempotencyKey": "mac-ap-\(approval.id)-\(UUID().uuidString.prefix(8))",
        ])
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            isSubmitting = false
        }
    }
}
