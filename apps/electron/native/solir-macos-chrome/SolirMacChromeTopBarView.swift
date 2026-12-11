import AppKit
import SwiftUI

struct SolirMacChromeTopBarView: View {
    @Bindable var store: SolirMacChromeStore
    @Environment(\.colorScheme) private var colorScheme

    private let modules: [(id: String, titleKey: SolirTextKey, icon: String)] = [
        ("chat", .navChat, "bubble.left.and.bubble.right"),
        ("automation", .navAutomation, "bolt.horizontal"),
        ("employees", .navEmployees, "person.2"),
        ("market", .navMarket, "shippingbox"),
    ]

    private var isDarkNow: Bool {
        switch store.projection.themePreference {
        case .dark:
            return true
        case .light:
            return false
        case .system:
            return colorScheme == .dark
        }
    }

    private var brandAccent: Color {
        if isDarkNow {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var activePillBg: Color {
        if isDarkNow {
            return Color.white.opacity(0.11)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255).opacity(0.09)
    }

    private var pendingApprovalCount: Int {
        store.projection.approvals.filter { $0.status == "pending" }.count
    }

    private var showSidebarExpandButton: Bool {
        store.sidebarCollapsed || store.isCompactWindow
    }

    private var leftClusterLeadingPadding: CGFloat {
        if showSidebarExpandButton {
            return 72
        }
        return 0
    }

    private var outerLeadingPadding: CGFloat {
        if store.sidebarCollapsed {
            return 14
        }
        return 6
    }

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 12) {
                HStack(spacing: 8) {
                    if showSidebarExpandButton {
                        Button {
                            store.onSidebarToggleRequested?()
                        } label: {
                            Image(systemName: "sidebar.leading")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(.secondary)
                                .frame(width: 36, height: 36)
                                .glassEffect(.regular.interactive(), in: .circle)
                        }
                        .buttonStyle(.plain)
                        .help(store.strings.text(.toolbarToggleSidebar))
                    }

                    HStack(spacing: 2) {
                        ForEach(modules, id: \.id) { mod in
                            modulePillButton(mod: mod)
                        }
                    }
                    .frame(height: 36)
                    .padding(.horizontal, 4)
                    .glassEffect(.regular.interactive(), in: .capsule)
                }
                .padding(.leading, leftClusterLeadingPadding)

                Spacer(minLength: 8)

                if store.projection.activeTab == "chat" {
                    HStack(spacing: 2) {
                        SolirChromeHeaderPillButton(
                            icon: "square.grid.2x2",
                            isActive: store.showQuickMenu,
                            showBadgeDot: pendingApprovalCount > 0
                        ) {
                            store.setQuickMenuVisible(!store.showQuickMenu)
                        }
                        .help(store.strings.text(.toolbarSessionOverview))

                        SolirChromeHeaderPillButton(
                            icon: "sidebar.right",
                            isActive: store.projection.workbenchOpen || store.projection.sideChatOpen
                        ) {
                            store.toggleWorkbenchSurface()
                        }
                        .help(store.strings.text(.toolbarWorkbenchTooltip))
                    }
                    .frame(height: 36)
                    .padding(.horizontal, 4)
                    .glassEffect(.regular.interactive(), in: .capsule)
                }
            }
        }
        .padding(.leading, outerLeadingPadding)
        .padding(.trailing, 14)
        .padding(.top, 10)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .ignoresSafeArea(.container, edges: .top)
        .background(SolirTitlebarDragZoomRegion())
    }

    private func modulePillButton(mod: (id: String, titleKey: SolirTextKey, icon: String)) -> some View {
        let isActive = store.projection.activeTab == mod.id
        let showLabel = !store.isCompactWindow || isActive
        return Button {
            store.projection.activeTab = mod.id
            store.dispatchIntent(["kind": "nav.setTab", "tab": mod.id])
        } label: {
            HStack(spacing: 5) {
                if mod.id == "chat" {
                    Image(nsImage: BrandIconRenderer.solirTemplateMark(size: 13))
                        .renderingMode(.template)
                        .frame(width: 13, height: 13)
                } else {
                    Image(systemName: mod.icon)
                        .font(.system(size: 11.5, weight: .medium))
                }
                if showLabel {
                    Text(store.strings.text(mod.titleKey))
                        .font(.system(size: 12, weight: pillWeight(isActive)))
                }
                if mod.id == "chat" && pendingApprovalCount > 0 {
                    Circle()
                        .fill(brandAccent)
                        .frame(width: 5.5, height: 5.5)
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 28)
            .foregroundStyle(pillForeground(isActive))
            .background(pillBackground(isActive), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private func pillWeight(_ active: Bool) -> Font.Weight {
        if active {
            return .semibold
        }
        return .medium
    }

    private func pillForeground(_ active: Bool) -> Color {
        if active {
            return brandAccent
        }
        return Color.secondary
    }

    private func pillBackground(_ active: Bool) -> Color {
        if active {
            return activePillBg
        }
        return Color.clear
    }
}

struct SolirChromeHeaderPillButton: View {
    var icon: String
    var isActive: Bool = false
    var showBadgeDot: Bool = false
    let action: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @State private var isHovered = false

    private var activeFg: Color {
        if colorScheme == .dark {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var activeBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.11)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255).opacity(0.09)
    }

    private var hoverBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.07)
        }
        return Color.black.opacity(0.05)
    }

    private var resolvedForeground: Color {
        if isActive || isHovered {
            return activeFg
        }
        return Color.secondary
    }

    private var resolvedBackground: Color {
        if isActive {
            return activeBg
        }
        if isHovered {
            return hoverBg
        }
        return Color.clear
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
                .frame(minWidth: 30)
                .frame(height: 28)
                .foregroundStyle(resolvedForeground)
                .background(resolvedBackground, in: Capsule())
                .overlay(alignment: .topTrailing) {
                    if showBadgeDot {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 5, height: 5)
                            .offset(x: -5, y: 5)
                    }
                }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
    }
}

struct SolirMacChromeQuickMenuView: View {
    @Bindable var store: SolirMacChromeStore
    var onMeasuredHeightChanged: ((CGFloat) -> Void)? = nil

    @Environment(\.colorScheme) private var colorScheme
    @State private var hoveredID: String?
    @State private var threadsExpanded = true

    private var totalAdded: Int {
        store.projection.diffs.reduce(0) { $0 + $1.added }
    }

    private var totalDeleted: Int {
        store.projection.diffs.reduce(0) { $0 + $1.deleted }
    }

    private var pendingApprovalCount: Int {
        store.projection.approvals.filter { $0.status == "pending" }.count
    }

    private var isDarkNow: Bool {
        switch store.projection.themePreference {
        case .dark:
            return true
        case .light:
            return false
        case .system:
            return colorScheme == .dark
        }
    }

    private var cardBg: Color {
        if isDarkNow {
            return Color(red: 28 / 255, green: 28 / 255, blue: 31 / 255).opacity(0.98)
        }
        return Color.white.opacity(0.98)
    }

    private var borderStroke: Color {
        if isDarkNow {
            return Color.white.opacity(0.11)
        }
        return Color.black.opacity(0.08)
    }

    private var dividerColor: Color {
        if isDarkNow {
            return Color.white.opacity(0.09)
        }
        return Color.black.opacity(0.07)
    }

    private var activeBg: Color {
        if isDarkNow {
            return Color.white.opacity(0.085)
        }
        return Color.black.opacity(0.055)
    }

    private var shadowOpacity: Double {
        if isDarkNow {
            return 0.42
        }
        return 0.14
    }

    private var chevronIcon: String {
        if threadsExpanded {
            return "chevron.down"
        }
        return "chevron.right"
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)

        VStack(alignment: .leading, spacing: 0) {
            headerRow
                .padding(.horizontal, 14)
                .padding(.top, 11)
                .padding(.bottom, 5)

            VStack(alignment: .leading, spacing: 2) {
                overviewRow(
                    id: "review",
                    icon: "doc.text.magnifyingglass",
                    title: store.strings.text(.quickmenuReview),
                    isActive: store.projection.workbenchOpen && store.projection.workbenchTab == "diff",
                    inlineContent: {
                        if !store.projection.diffs.isEmpty {
                            HStack(spacing: 5) {
                                Text("+\(totalAdded)")
                                    .foregroundStyle(Color(red: 34 / 255, green: 139 / 255, blue: 74 / 255))
                                Text("-\(totalDeleted)")
                                    .foregroundStyle(Color(red: 205 / 255, green: 56 / 255, blue: 56 / 255))
                            }
                            .font(.system(size: 13, weight: .regular).monospacedDigit())
                        }
                    },
                    trailingContent: { EmptyView() },
                    action: { store.openWorkbenchSurface(tab: "diff") }
                )

                overviewRow(
                    id: "files",
                    icon: "doc",
                    title: store.strings.text(.quickmenuFiles),
                    isActive: store.projection.workbenchOpen && store.projection.workbenchTab == "files",
                    inlineContent: { EmptyView() },
                    trailingContent: { EmptyView() },
                    action: { store.openWorkbenchSurface(tab: "files") }
                )

                overviewRow(
                    id: "terminal",
                    icon: "terminal",
                    title: store.strings.text(.quickmenuTerminal),
                    isActive: store.projection.workbenchOpen && store.projection.workbenchTab == "terminal",
                    inlineContent: { EmptyView() },
                    trailingContent: { EmptyView() },
                    action: { store.openWorkbenchSurface(tab: "terminal") }
                )

                overviewRow(
                    id: "browser",
                    icon: "globe",
                    title: store.strings.text(.quickmenuBrowser),
                    isActive: store.projection.workbenchOpen && store.projection.workbenchTab == "browser",
                    inlineContent: { EmptyView() },
                    trailingContent: { EmptyView() },
                    action: { store.openWorkbenchSurface(tab: "browser") }
                )

                overviewRow(
                    id: "mcp",
                    icon: "puzzlepiece.extension",
                    title: store.strings.text(.quickmenuMcp),
                    isActive: store.projection.activeDestination == "mcp",
                    inlineContent: {
                        if !store.projection.sessionMcpUsage.isEmpty {
                            quietBadge("\(store.projection.sessionMcpUsage.count)")
                        }
                    },
                    trailingContent: {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    },
                    action: {
                        store.setQuickMenuVisible(false)
                        store.dispatchIntent(["kind": "ade.selectDestination", "destination": "mcp"])
                    }
                )
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 8)

            Rectangle()
                .fill(dividerColor)
                .frame(height: 1)

            footerSection
                .padding(.horizontal, 6)
                .padding(.vertical, 6)
        }
        .frame(width: 268)
        .background(cardBg, in: shape)
        .overlay(shape.stroke(borderStroke, lineWidth: 1))
        .shadow(color: .black.opacity(shadowOpacity), radius: 24, y: 10)
        .padding(12)
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.height
        } action: { nextHeight in
            onMeasuredHeightChanged?(nextHeight)
        }
    }

    private var headerRow: some View {
        HStack(spacing: 6) {
            Text(store.strings.text(.quickmenuOverview))
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)

            Spacer(minLength: 4)

            Menu {
                Button {
                    store.setQuickMenuVisible(false)
                    if store.projection.activeTab != "chat" {
                        store.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
                    }
                    store.dispatchIntent(["kind": "ui.toggleSideChat"])
                } label: {
                    Label(store.strings.text(.quickmenuSideChat), systemImage: "bubble.left.and.bubble.right")
                }

                Button {
                    store.openWorkbenchSurface(tab: "browser")
                } label: {
                    Label(store.strings.text(.quickmenuBrowser), systemImage: "globe")
                }

                Button {
                    store.openWorkbenchSurface(tab: "tasks")
                } label: {
                    Label(approvalsMenuLabel(), systemImage: "checklist")
                }

                Divider()

                Button {
                    store.setQuickMenuVisible(false)
                    store.dispatchIntent(["kind": "nav.setTab", "tab": "market"])
                } label: {
                    Label(store.strings.text(.quickmenuPlugins), systemImage: "shippingbox")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.secondary)
                    .rotationEffect(.degrees(90))
                    .frame(width: 24, height: 24)
                    .background(hoverBackground(id: "hdr-menu"), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .onHover { inside in
                updateHover(id: "hdr-menu", inside: inside)
            }
        }
    }

    private var footerSection: some View {
        let threads = store.projection.sessionThreads
        let hasRunning = threads.contains { $0.status == "running" }

        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 7) {
                Button {
                    if !threads.isEmpty {
                        withAnimation(.easeOut(duration: 0.15)) {
                            threadsExpanded.toggle()
                        }
                    }
                } label: {
                    HStack(spacing: 7) {
                        Text(store.strings.text(.quickmenuThreads))
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(.secondary)
                        quietBadge("\(threads.count)")
                        if hasRunning {
                            Circle()
                                .fill(Color.green)
                                .frame(width: 5, height: 5)
                        }
                        Spacer(minLength: 4)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if pendingApprovalCount > 0 {
                    Button {
                        store.openWorkbenchSurface(tab: "tasks")
                    } label: {
                        Text("\(pendingApprovalCount)")
                            .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                            .foregroundStyle(Color.orange)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.orange.opacity(0.14), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .help(store.strings.text(.quickmenuPendingApprovals))
                }

                if !threads.isEmpty {
                    Button {
                        withAnimation(.easeOut(duration: 0.15)) {
                            threadsExpanded.toggle()
                        }
                    } label: {
                        Image(systemName: chevronIcon)
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                            .frame(width: 18, height: 18)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 34)
            .background(
                hoverBackground(id: "footer-threads"),
                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
            )
            .onHover { inside in
                updateHover(id: "footer-threads", inside: inside)
            }

            if !threads.isEmpty && threadsExpanded {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(threads) { th in
                            threadRow(th)
                        }
                    }
                }
                .frame(maxHeight: 150)
            }
        }
    }

    private func threadRow(_ th: SolirChromeSessionThread) -> some View {
        let rowId = "th-\(th.id)"
        return Button {
            store.openWorkbenchSurface(tab: "diff")
        } label: {
            HStack(spacing: 8) {
                Circle()
                    .fill(threadStatusColor(th.status))
                    .frame(width: 6, height: 6)
                Text(th.title)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let added = th.added, let deleted = th.deleted, added + deleted > 0 {
                    Text("+\(added) -\(deleted)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 30)
            .background(
                hoverBackground(id: rowId),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { inside in
            updateHover(id: rowId, inside: inside)
        }
    }

    private func overviewRow<InlineContent: View, TrailingContent: View>(
        id: String,
        icon: String,
        title: String,
        isActive: Bool,
        @ViewBuilder inlineContent: () -> InlineContent,
        @ViewBuilder trailingContent: () -> TrailingContent,
        action: @escaping () -> Void
    ) -> some View {
        let highlighted = isActive || hoveredID == id
        return Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 13.5, weight: .regular))
                    .foregroundStyle(.secondary)
                    .frame(width: 18)

                Text(title)
                    .font(.system(size: 13.5, weight: .regular))
                    .foregroundStyle(.primary)

                inlineContent()

                Spacer(minLength: 6)

                trailingContent()
            }
            .padding(.horizontal, 10)
            .frame(height: 36)
            .background(
                rowBg(highlighted: highlighted),
                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { inside in
            updateHover(id: id, inside: inside)
        }
    }

    private func quietBadge(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11, weight: .medium).monospacedDigit())
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }

    private func approvalsMenuLabel() -> String {
        let base = store.strings.text(.quickmenuApprovals)
        if pendingApprovalCount > 0 {
            return "\(base) (\(pendingApprovalCount))"
        }
        return base
    }

    private func threadStatusColor(_ status: String) -> Color {
        if status == "running" {
            return .green
        }
        if status == "error" {
            return .red
        }
        return .secondary
    }

    private func rowBg(highlighted: Bool) -> Color {
        if highlighted {
            return activeBg
        }
        return Color.clear
    }

    private func hoverBackground(id: String) -> Color {
        if hoveredID == id {
            return activeBg
        }
        return Color.clear
    }

    private func updateHover(id: String, inside: Bool) {
        if inside {
            hoveredID = id
        } else if hoveredID == id {
            hoveredID = nil
        }
    }
}
