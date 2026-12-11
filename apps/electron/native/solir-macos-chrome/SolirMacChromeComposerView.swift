import AppKit
import SwiftUI

struct SolirMacChromeComposerTextView: NSViewRepresentable {
    @Binding var text: String
    @Binding var measuredHeight: CGFloat
    var placeholder: String
    var onSubmit: () -> Void
    var onSpecialKey: ((UInt16) -> Bool)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder

        let textView = SolirChromeSubmitTextView()
        textView.delegate = context.coordinator
        textView.onSubmit = { context.coordinator.submit() }
        textView.onSpecialKey = { keyCode in context.coordinator.handleSpecialKey(keyCode) }
        if textView.placeholderString != placeholder {
            textView.placeholderString = placeholder
            textView.needsDisplay = true
        }
        textView.drawsBackground = false
        textView.isRichText = false
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.font = NSFont.systemFont(ofSize: 14, weight: .regular)
        textView.textColor = .labelColor
        textView.insertionPointColor = .labelColor
        textView.textContainerInset = NSSize(width: 2, height: 6)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.lineFragmentPadding = 2

        scrollView.documentView = textView
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let textView = scrollView.documentView as? SolirChromeSubmitTextView else {
            return
        }
        let textChanged = textView.string != text
        if textChanged {
            textView.string = text
            textView.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
            textView.needsDisplay = true
        }
        if textView.placeholderString != placeholder {
            textView.placeholderString = placeholder
            textView.needsDisplay = true
        }
        context.coordinator.recalculateHeightIfNeeded(for: textView, width: scrollView.bounds.width, force: textChanged)
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: SolirMacChromeComposerTextView
        private var lastMeasuredWidth: CGFloat = 0
        private var lastMeasuredLength: Int = -1

        init(parent: SolirMacChromeComposerTextView) {
            self.parent = parent
        }

        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? SolirChromeSubmitTextView else {
                return
            }
            parent.text = textView.string
            textView.needsDisplay = true
            recalculateHeightIfNeeded(for: textView, width: textView.bounds.width, force: true)
        }

        func submit() {
            parent.onSubmit()
        }

        func handleSpecialKey(_ keyCode: UInt16) -> Bool {
            parent.onSpecialKey?(keyCode) ?? false
        }

        func recalculateHeightIfNeeded(for textView: NSTextView, width: CGFloat, force: Bool) {
            let textLen = (textView.string as NSString).length
            let widthChanged = abs(width - lastMeasuredWidth) > 2
            guard force || widthChanged || textLen != lastMeasuredLength else {
                return
            }
            lastMeasuredWidth = width
            lastMeasuredLength = textLen
            guard let layoutManager = textView.layoutManager,
                  let container = textView.textContainer else {
                return
            }
            layoutManager.ensureLayout(for: container)
            let used = layoutManager.usedRect(for: container).height + 16
            let clamped = min(max(used, 42), 144)
            if abs(parent.measuredHeight - clamped) > 1 {
                Task { @MainActor [weak self] in
                    self?.parent.measuredHeight = clamped
                }
            }
        }
    }
}

final class SolirChromeSubmitTextView: NSTextView {
    var onSubmit: (() -> Void)?
    var onSpecialKey: ((UInt16) -> Bool)?
    var placeholderString: String = ""

    override func keyDown(with event: NSEvent) {
        if !hasMarkedText(), let onSpecialKey, onSpecialKey(event.keyCode) {
            return
        }
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        let hasShift = event.modifierFlags.contains(.shift)
        if isReturn && !hasShift && !hasMarkedText() {
            onSubmit?()
            return
        }
        super.keyDown(with: event)
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        if string.isEmpty && !placeholderString.isEmpty {
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font ?? NSFont.systemFont(ofSize: 14),
                .foregroundColor: NSColor.tertiaryLabelColor,
            ]
            let inset = textContainerInset
            let rect = NSRect(
                x: inset.width + (textContainer?.lineFragmentPadding ?? 2),
                y: inset.height,
                width: max(0, bounds.width - inset.width * 2 - 8),
                height: max(20, bounds.height - inset.height * 2)
            )
            (placeholderString as NSString).draw(in: rect, withAttributes: attrs)
        }
    }
}

struct SolirMacChromeComposerView: View {
    @Bindable var store: SolirMacChromeStore
    var onDockGeometryChanged: ((CGFloat, CGFloat) -> Void)? = nil

    @State private var draft = ""
    @State private var editorHeight: CGFloat = 42
    @State private var dockCardHeight: CGFloat = 126
    @State private var showTelemetry = false
    @State private var showEngineModelPopover = false
    @State private var showProjectSwitcher = false
    @State private var showBranchPopover = false
    @State private var projectFilter = ""
    @State private var slashDismissedForDraft: String? = nil
    @State private var slashSelectedIndex = 0
    @State private var isUploadingAttachment = false
    @State private var uploadErrorMessage: String?
    @Environment(\.colorScheme) private var colorScheme

    private let fallbackCliOptions: [(id: String, short: String, label: String)] = [
        ("claude", "Claude", "Claude Code"),
        ("codex", "Codex", "Codex CLI"),
        ("agy", "AGY", "Antigravity CLI"),
        ("qwen", "Qwen", "Qwen Code"),
        ("gemini", "Gemini", "Gemini CLI"),
        ("dsh", "DeepSeek", "DeepSeek Harness"),
    ]

    private var activeCLI: SolirChromeCLI? {
        store.projection.clis.first(where: { $0.id == store.projection.selectedCli })
    }

    private var activeEngineShortLabel: String {
        if let fallback = fallbackCliOptions.first(where: { $0.id == store.projection.selectedCli }) {
            return fallback.short
        }
        return activeCLI?.name ?? store.projection.selectedCli
    }

    private var activeCLIModels: [String] {
        activeCLI?.models ?? []
    }

    private var activeDefaultModel: String {
        if let def = activeCLI?.defaultModel, !def.isEmpty {
            return def
        }
        return activeCLIModels.first ?? store.strings.text(.composerEffortDefault)
    }

    private var activeModelDisplayLabel: String {
        let sel = store.projection.selectedModel
        if !sel.isEmpty && (activeCLIModels.isEmpty || activeCLIModels.contains(sel)) {
            return sel
        }
        return activeDefaultModel
    }

    private var activeEffortLevels: [String] {
        guard let cli = activeCLI else {
            return []
        }
        if let perModel = cli.modelEffortLevels[activeModelDisplayLabel] {
            return perModel
        }
        return cli.effortLevels
    }

    private var activeDefaultEffort: String {
        guard let def = activeCLI?.defaultEffort,
              !def.isEmpty,
              activeEffortLevels.contains(def) else {
            return ""
        }
        return def
    }

    private var activeEffortDisplayLabel: String {
        let sel = store.projection.selectedEffort
        if !sel.isEmpty && activeEffortLevels.contains(sel) {
            return store.strings.effortLabel(sel)
        }
        if !activeDefaultEffort.isEmpty {
            return store.strings.effortLabel(activeDefaultEffort)
        }
        return store.strings.text(.composerEffortDefault)
    }

    private var isDarkNow: Bool {
        if store.projection.themePreference == .dark {
            return true
        }
        if store.projection.themePreference == .light {
            return false
        }
        return colorScheme == .dark
    }

    private var isCustomEffortSelected: Bool {
        let sel = store.projection.selectedEffort
        return !sel.isEmpty && activeEffortLevels.contains(sel)
    }

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !store.projection.isStreaming
    }

    private var innerCardBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.05)
        }
        return Color.primary.opacity(0.03)
    }

    private var innerCardBorder: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.08)
        }
        return Color.primary.opacity(0.06)
    }

    private var sendActiveBg: Color {
        if colorScheme == .dark {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 25 / 255, green: 24 / 255, blue: 22 / 255)
    }

    private var sendActiveFg: Color {
        if colorScheme == .dark {
            return Color(red: 13 / 255, green: 13 / 255, blue: 14 / 255)
        }
        return Color(red: 248 / 255, green: 247 / 255, blue: 242 / 255)
    }

    private var activeProject: SolirChromeProject? {
        guard let activeId = store.projection.activeProjectId, !activeId.isEmpty else {
            return nil
        }
        return store.projection.projects.first(where: { $0.id == activeId })
    }

    private var hasMountedCapabilities: Bool {
        !store.projection.composerAttachments.isEmpty
            || !store.projection.composerMountedSkills.isEmpty
            || !store.projection.composerMountedMcps.isEmpty
    }

    private var activeSlashQuery: String? {
        if let q = SolirChromeSlashQueryParser.extractTrailingQuery(from: draft),
           slashDismissedForDraft != draft {
            return q
        }
        return nil
    }

    private var slashItems: [SolirChromeSlashItem] {
        guard let q = activeSlashQuery else {
            return []
        }
        return SolirChromeSlashQueryParser.filteredItems(
            query: q,
            skills: store.projection.skills,
            mcps: store.projection.mcpServers
        )
    }

    private var isSlashPickerVisible: Bool {
        activeSlashQuery != nil
    }

    var body: some View {
        let outerShape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        let innerShape = RoundedRectangle(cornerRadius: 17, style: .continuous)

        VStack(alignment: .leading, spacing: 8) {
            if let slashQuery = activeSlashQuery {
                SolirMacChromeSlashPickerView(
                    store: store,
                    query: slashQuery,
                    items: slashItems,
                    selectedIndex: $slashSelectedIndex,
                    accentColor: sendActiveBg,
                    onSelect: selectSlashItem,
                    onDismiss: {
                        slashDismissedForDraft = draft
                    }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            VStack(spacing: 4) {
                topContextSwitcherBar

                VStack(spacing: 8) {
                    if hasMountedCapabilities {
                        mountedCapabilitiesStrip
                    }

                    if let uploadErrorMessage {
                        uploadErrorBanner(message: uploadErrorMessage)
                    }

                    SolirMacChromeComposerTextView(
                        text: $draft,
                        measuredHeight: $editorHeight,
                        placeholder: store.strings.text(.composerPlaceholder),
                        onSubmit: submitPrompt,
                        onSpecialKey: handleSlashSpecialKey
                    )
                    .frame(height: editorHeight)
                    .onChange(of: draft) { _, newDraft in
                        slashSelectedIndex = 0
                        if newDraft.isEmpty {
                            slashDismissedForDraft = nil
                        }
                    }

                    bottomControlsRow
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(innerCardBg, in: innerShape)
                .overlay(innerShape.stroke(innerCardBorder, lineWidth: 1))
            }
            .padding(5)
            .frame(maxWidth: 700)
            .glassEffect(.regular.interactive(), in: outerShape)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { nextCardHeight in
                dockCardHeight = nextCardHeight
            }
        }
        .frame(maxWidth: 700)
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .padding(.bottom, 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .animation(.easeOut(duration: 0.15), value: isSlashPickerVisible)
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.height
        } action: { totalHeight in
            onDockGeometryChanged?(totalHeight, dockCardHeight)
        }
    }

    private var mountedCapabilitiesStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(store.projection.composerMountedSkills, id: \.self) { skill in
                    mountedPill(icon: "sparkles", text: skill) {
                        store.dispatchIntent(["kind": "composer.toggleSkill", "name": skill])
                    }
                }
                ForEach(store.projection.composerMountedMcps, id: \.self) { mcp in
                    mountedPill(icon: "puzzlepiece.extension", text: mcp) {
                        store.dispatchIntent(["kind": "composer.toggleMcp", "name": mcp])
                    }
                }
                ForEach(store.projection.composerAttachments, id: \.self) { path in
                    mountedPill(icon: "paperclip", text: path) {
                        store.dispatchIntent(["kind": "composer.removeAttachment", "path": path])
                    }
                }
            }
        }
    }

    private func uploadErrorBanner(message: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 11))
                .foregroundStyle(.red)
            Text(message)
                .font(.system(size: 11))
                .foregroundStyle(.red)
                .lineLimit(1)
            Spacer()
            Button {
                uploadErrorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        }
    }

    private var bottomControlsRow: some View {
        HStack(spacing: 8) {
            Button(action: pickAndUploadAttachments) {
                Group {
                    if isUploadingAttachment {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "paperclip")
                            .font(.system(size: 12, weight: .medium))
                    }
                }
                .foregroundStyle(attachmentForeground)
                .frame(width: 28, height: 28)
                .background(Color.primary.opacity(0.05), in: Circle())
                .overlay(Circle().stroke(Color.primary.opacity(0.10), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(isUploadingAttachment)
            .help(store.strings.text(.composerAttachTooltip))

            Button {
                showEngineModelPopover.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(nsImage: BrandIconRenderer.cliIcon(
                        for: store.projection.selectedCli,
                        size: 14,
                        isDark: isDarkNow
                    ))
                    .interpolation(.high)
                    .frame(width: 14, height: 14)
                    Text(activeEngineShortLabel)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.primary)
                    if !activeCLIModels.isEmpty || !activeDefaultModel.isEmpty {
                        Text("·")
                            .foregroundStyle(.tertiary)
                        Text(activeModelDisplayLabel)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .frame(maxWidth: 165)
                    }
                    if !activeEffortLevels.isEmpty {
                        Text("·")
                            .foregroundStyle(.tertiary)
                        Text(activeEffortDisplayLabel)
                            .font(.system(size: 11.5, weight: effortWeight))
                            .foregroundStyle(effortForeground)
                    }
                    Image(systemName: "chevron.down")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 10)
                .frame(height: 28)
                .background(Color.primary.opacity(0.06), in: Capsule())
                .overlay(Capsule().stroke(Color.primary.opacity(0.10), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .fixedSize(horizontal: true, vertical: false)
            .overlay(alignment: .leading) {
                Color.clear
                    .frame(width: 68, height: 28)
                    .allowsHitTesting(false)
                    .popover(isPresented: $showEngineModelPopover, arrowEdge: .top) {
                        unifiedEngineModelPopover
                    }
            }
            .help(store.strings.text(.composerEnginePopoverTooltip))

            Spacer(minLength: 8)

            HStack(spacing: 4) {
                Image(systemName: "sparkles")
                    .font(.system(size: 11))
                Text("Solir")
                    .font(.system(size: 11.5, weight: .medium))
            }
            .foregroundStyle(.secondary)

            if store.projection.isStreaming {
                Button {
                    store.dispatchIntent(["kind": "chat.stop"])
                } label: {
                    Image(systemName: "stop.fill")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Color.white)
                        .frame(width: 32, height: 32)
                        .background(Color.red.opacity(0.9), in: Circle())
                }
                .buttonStyle(.plain)
                .help(store.strings.text(.composerStopTooltip))
            } else {
                Button(action: submitPrompt) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(sendButtonForeground)
                        .frame(width: 32, height: 32)
                        .background(sendButtonBackground, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
                .help(store.strings.text(.composerSendTooltip))
            }
        }
    }

    private var topContextSwitcherBar: some View {
        HStack(spacing: 6) {
            Button {
                showTelemetry.toggle()
            } label: {
                HStack(spacing: 5) {
                    Circle()
                        .fill(runtimeDotColor)
                        .frame(width: 6, height: 6)
                    Text(store.strings.text(.composerLocalHost))
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 7)
                .frame(height: 24)
                .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showTelemetry, arrowEdge: .top) {
                runtimeTelemetryPopover
            }

            Text("·")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(.tertiary)

            Button {
                showProjectSwitcher.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "folder")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(projectIconColor)
                    Text(activeProject?.name ?? store.strings.text(.composerNoProject))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 7)
                .frame(height: 24)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showProjectSwitcher, arrowEdge: .top) {
                workspaceSwitcherPopover
            }
            .help(store.strings.text(.composerSwitchProjectTooltip))

            if let proj = activeProject {
                let dirs = projectDirs(for: proj)
                Text("·")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(.tertiary)

                Button {
                    showBranchPopover.toggle()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 10.5, weight: .medium))
                        Text(proj.branch)
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                            .lineLimit(1)
                        if dirs.count > 1 {
                            Text("· \(dirs.count) \(store.strings.text(.sidebarDirsUnit))")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.tertiary)
                        }
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .frame(height: 24)
                    .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                .buttonStyle(.plain)
                .popover(isPresented: $showBranchPopover, arrowEdge: .top) {
                    branchAndDirsPopover(for: proj)
                }
            }

            Spacer(minLength: 8)
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
    }

    private var workspaceSwitcherPopover: some View {
        let trimmedFilter = projectFilter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let projects = store.projection.projects.filter { proj in
            trimmedFilter.isEmpty
                || proj.name.lowercased().contains(trimmedFilter)
                || proj.dir.lowercased().contains(trimmedFilter)
        }

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(store.strings.text(.composerSwitchProjectTitle))
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Text("\(store.projection.projects.count)")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
            }

            if store.projection.projects.count > 4 {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11))
                        .foregroundStyle(.tertiary)
                    TextField(store.strings.text(.composerFilterProjects), text: $projectFilter)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                }
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(projects) { proj in
                        projectSwitcherRow(proj)
                    }
                }
            }
            .frame(maxHeight: 230)

            Divider()

            Button {
                store.dispatchIntent(["kind": "project.select", "projectId": NSNull()])
                projectFilter = ""
                showProjectSwitcher = false
            } label: {
                let noProject = activeProject == nil
                HStack(spacing: 8) {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                    Text(store.strings.text(.composerQuickChatOption))
                        .font(.system(size: 12, weight: rowWeight(noProject)))
                    Spacer()
                    if noProject {
                        Image(systemName: "checkmark")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(sendActiveBg)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(
                    selectedRowBg(noProject, opacity: 0.07),
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)

            Button {
                showProjectSwitcher = false
                store.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus.circle.fill")
                        .font(.system(size: 12.5))
                    Text(store.strings.text(.composerAddProjectOption))
                        .font(.system(size: 12, weight: .semibold))
                    Spacer()
                }
                .foregroundStyle(sendActiveBg)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(12)
        .frame(width: 310)
    }

    private func projectSwitcherRow(_ proj: SolirChromeProject) -> some View {
        let isSelected = proj.id == store.projection.activeProjectId
        let dirsCount = projectDirs(for: proj).count
        return Button {
            store.dispatchIntent(["kind": "project.select", "projectId": proj.id])
            projectFilter = ""
            showProjectSwitcher = false
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "folder")
                    .font(.system(size: 12))
                    .foregroundStyle(selectedAccentOrSecondary(isSelected))
                VStack(alignment: .leading, spacing: 1) {
                    Text(proj.name)
                        .font(.system(size: 12.5, weight: rowWeight(isSelected)))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(abbreviatedPath(proj.dir))
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                if dirsCount > 1 {
                    Text("\(dirsCount)")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                }
                Text(proj.branch)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(sendActiveBg)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(
                selectedRowBg(isSelected, opacity: 0.08),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func branchAndDirsPopover(for project: SolirChromeProject) -> some View {
        let dirs = projectDirs(for: project)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(store.strings.text(.composerBranchTitle))
                    .font(.system(size: 12, weight: .semibold))
                Spacer()
                Text(project.branch)
                    .font(.system(size: 11.5, design: .monospaced))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.07), in: Capsule())
            }
            Divider()
            Text("\(store.strings.text(.composerBoundDirsTitle)) (\(dirs.count))")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary)
            ForEach(dirs, id: \.self) { dir in
                HStack(spacing: 6) {
                    Image(systemName: "folder")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    Text(abbreviatedPath(dir))
                        .font(.system(size: 11, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 4)
                    Button {
                        NSWorkspace.shared.open(URL(fileURLWithPath: dir))
                    } label: {
                        Image(systemName: "arrow.up.forward.square")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help(store.strings.text(.composerRevealInFinder))
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
        }
        .padding(12)
        .frame(width: 320)
    }

    private var runtimeTelemetryPopover: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(store.strings.text(.composerTelemetryTitle))
                .font(.system(size: 13, weight: .semibold))
            LabeledContent(
                store.strings.text(.composerRuntimeModeLabel),
                value: runtimeStatusText
            )
            LabeledContent(store.strings.text(.composerEphemeralConfigLabel), value: "~/.solir/runs/")
            Text(store.strings.text(.composerZeroIntrusionNote))
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
        }
        .font(.system(size: 12))
        .padding(14)
        .frame(width: 290)
    }

    private var unifiedEngineModelPopover: some View {
        let engines = resolvedEngineList()

        return VStack(alignment: .leading, spacing: 12) {
            if store.projection.cliLocked {
                HStack(spacing: 8) {
                    Image(nsImage: BrandIconRenderer.cliIcon(
                        for: store.projection.selectedCli,
                        size: 14,
                        isDark: isDarkNow
                    ))
                    .interpolation(.high)
                    .frame(width: 14, height: 14)

                    Text(activeCLI?.name ?? activeEngineShortLabel)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.primary)

                    Spacer()

                    HStack(spacing: 4) {
                        Image(systemName: "lock.fill")
                            .font(.system(size: 9.5, weight: .semibold))
                        Text(store.strings.text(.composerSessionLocked))
                            .font(.system(size: 10.5, weight: .medium))
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Color.primary.opacity(0.06), in: Capsule())
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text(store.strings.text(.composerExecutionEngine))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.secondary)

                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 82), spacing: 6)], spacing: 6) {
                        ForEach(engines, id: \.id) { eng in
                            engineGridButton(eng)
                        }
                    }
                }
            }

            if !activeEffortLevels.isEmpty {
                Divider()
                SolirMacChromeEffortSlider(
                    levels: activeEffortLevels,
                    selectedEffort: store.projection.selectedEffort,
                    defaultEffort: activeDefaultEffort,
                    modelName: activeModelDisplayLabel,
                    isDark: isDarkNow,
                    strings: store.strings,
                    onSelectEffort: { effort in
                        store.dispatchIntent(["kind": "nav.setEffort", "effort": effort])
                    }
                )
            }

            if !activeCLIModels.isEmpty {
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    Text("\(activeEngineShortLabel) · \(store.strings.text(.composerModelSection))")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.secondary)

                    ScrollView {
                        VStack(alignment: .leading, spacing: 2) {
                            let useDefault = store.projection.selectedModel.isEmpty
                                || !activeCLIModels.contains(store.projection.selectedModel)
                            modelRow(
                                title: "\(store.strings.text(.composerEffortDefault)) (\(activeDefaultModel))",
                                modelID: activeDefaultModel,
                                isSelected: useDefault
                            ) {
                                store.dispatchIntent(["kind": "nav.setModel", "model": ""])
                                showEngineModelPopover = false
                            }
                            ForEach(activeCLIModels, id: \.self) { mdl in
                                modelRow(
                                    title: mdl,
                                    modelID: mdl,
                                    isSelected: store.projection.selectedModel == mdl
                                ) {
                                    store.dispatchIntent(["kind": "nav.setModel", "model": mdl])
                                    showEngineModelPopover = false
                                }
                            }
                        }
                    }
                    .frame(maxHeight: 220)
                }
            }
        }
        .padding(14)
        .frame(width: 320)
    }

    private func engineGridButton(_ eng: (id: String, name: String, found: Bool)) -> some View {
        let isSelected = eng.id == store.projection.selectedCli
        let iconDark: Bool
        if isSelected {
            iconDark = !isDarkNow
        } else {
            iconDark = isDarkNow
        }
        let dotColor: Color
        if eng.found {
            dotColor = .green
        } else {
            dotColor = Color.secondary.opacity(0.35)
        }
        return Button {
            store.dispatchIntent(["kind": "nav.setCli", "cli": eng.id])
        } label: {
            HStack(spacing: 5) {
                Image(nsImage: BrandIconRenderer.cliIcon(
                    for: eng.id,
                    size: 13,
                    isDark: iconDark
                ))
                .interpolation(.high)
                .frame(width: 13, height: 13)
                Text(eng.name)
                    .font(.system(size: 12, weight: rowWeight(isSelected)))
                    .lineLimit(1)
                Circle()
                    .fill(dotColor)
                    .frame(width: 4.5, height: 4.5)
            }
            .foregroundStyle(engineButtonForeground(isSelected))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(
                engineButtonBackground(isSelected),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
        }
        .buttonStyle(.plain)
    }

    private func modelRow(
        title: String,
        modelID: String,
        isSelected: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(nsImage: BrandIconRenderer.modelVendorIcon(
                    for: modelID,
                    fallbackCLI: store.projection.selectedCli,
                    size: 14,
                    isDark: isDarkNow
                ))
                .interpolation(.high)
                .frame(width: 14, height: 14)

                Text(title)
                    .font(.system(size: 12, weight: rowWeight(isSelected), design: .monospaced))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer()
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.primary)
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .background(
                selectedRowBg(isSelected, opacity: 0.08),
                in: RoundedRectangle(cornerRadius: 7, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func mountedPill(icon: String, text: String, onRemove: @escaping () -> Void) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 10.5))
                .foregroundStyle(.secondary)
            Text(text)
                .font(.system(size: 11, weight: .medium))
                .lineLimit(1)
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(0.06), in: Capsule())
        .overlay(Capsule().stroke(Color.primary.opacity(0.09), lineWidth: 1))
    }

    private func selectSlashItem(_ item: SolirChromeSlashItem) {
        if SolirChromeSlashQueryParser.extractTrailingQuery(from: draft) != nil {
            draft = SolirChromeSlashQueryParser.stripTrailingSlashToken(from: draft)
        }
        slashDismissedForDraft = nil
        slashSelectedIndex = 0
        switch item {
        case .skill(let skill):
            store.dispatchIntent(["kind": "composer.toggleSkill", "name": skill.name])
        case .mcp(let mcp):
            store.dispatchIntent(["kind": "composer.toggleMcp", "name": mcp.name])
        }
    }

    private func handleSlashSpecialKey(_ keyCode: UInt16) -> Bool {
        guard isSlashPickerVisible else {
            return false
        }
        let count = slashItems.count
        switch keyCode {
        case 53:
            slashDismissedForDraft = draft
            return true
        case 125:
            if count > 0 {
                slashSelectedIndex = (slashSelectedIndex + 1) % count
            }
            return true
        case 126:
            if count > 0 {
                slashSelectedIndex = (slashSelectedIndex - 1 + count) % count
            }
            return true
        case 36, 76, 48:
            if count > 0 {
                let clamped = min(max(slashSelectedIndex, 0), count - 1)
                selectSlashItem(slashItems[clamped])
                return true
            }
            return false
        default:
            return false
        }
    }

    private func submitPrompt() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !store.projection.isStreaming else {
            return
        }
        draft = ""
        slashDismissedForDraft = nil
        editorHeight = 42
        let sessionId: String
        if store.projection.activeSessionId.isEmpty {
            sessionId = "sess-\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(4).lowercased())"
        } else {
            sessionId = store.projection.activeSessionId
        }
        let idempotencyKey = "mac-\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(6))"
        store.dispatchIntent([
            "kind": "chat.send",
            "sessionId": sessionId,
            "prompt": trimmed,
            "cli": store.projection.selectedCli,
            "model": store.projection.selectedModel,
            "effort": store.projection.selectedEffort,
            "attachments": store.projection.composerAttachments,
            "mountedSkills": store.projection.composerMountedSkills,
            "mountedMcps": store.projection.composerMountedMcps,
            "idempotencyKey": idempotencyKey,
        ])
    }

    private func pickAndUploadAttachments() {
        let panel = NSOpenPanel()
        panel.title = store.strings.text(.composerAttachDialogTitle)
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        guard panel.runModal() == .OK, !panel.urls.isEmpty else {
            return
        }
        let urls = panel.urls
        uploadErrorMessage = nil
        isUploadingAttachment = true
        Task {
            await uploadFiles(urls: urls)
            await MainActor.run {
                isUploadingAttachment = false
            }
        }
    }

    private func uploadFiles(urls: [URL]) async {
        for url in urls {
            do {
                let data = try Data(contentsOf: url)
                let filename = url.lastPathComponent
                let encoded = data.base64EncodedString()
                await MainActor.run {
                    store.dispatchIntent([
                        "kind": "composer.uploadAttachment",
                        "filename": filename,
                        "contentBase64": encoded,
                    ])
                }
            } catch {
                await MainActor.run {
                    uploadErrorMessage = error.localizedDescription
                }
            }
        }
    }

    private func resolvedEngineList() -> [(id: String, name: String, found: Bool)] {
        let discovered = store.projection.clis
        if discovered.isEmpty {
            return fallbackCliOptions.map { ($0.id, $0.short, true) }
        }
        return discovered.map { cli in
            let shortName = fallbackCliOptions.first(where: { $0.id == cli.id })?.short ?? cli.name
            return (cli.id, shortName, cli.found)
        }
    }

    private func projectDirs(for project: SolirChromeProject) -> [String] {
        if let dirs = project.dirs, !dirs.isEmpty {
            return dirs
        }
        return [project.dir]
    }

    private func abbreviatedPath(_ path: String) -> String {
        let home = NSHomeDirectory()
        if path == home {
            return "~"
        }
        if path.hasPrefix(home + "/") {
            return "~" + path.dropFirst(home.count)
        }
        return path
    }

    private var attachmentForeground: Color {
        if store.projection.composerAttachments.isEmpty {
            return Color.secondary
        }
        return sendActiveBg
    }

    private var effortWeight: Font.Weight {
        if isCustomEffortSelected {
            return .semibold
        }
        return .medium
    }

    private var effortForeground: Color {
        if isCustomEffortSelected {
            return sendActiveBg
        }
        return .secondary
    }

    private var sendButtonForeground: Color {
        if canSend {
            return sendActiveFg
        }
        return Color.secondary
    }

    private var sendButtonBackground: Color {
        if canSend {
            return sendActiveBg
        }
        return Color.primary.opacity(0.08)
    }

    private var runtimeDotColor: Color {
        if store.projection.runtimeMode == "live" {
            return Color(red: 34 / 255, green: 197 / 255, blue: 94 / 255)
        }
        return Color.secondary
    }

    private var runtimeStatusText: String {
        if store.projection.runtimeMode == "live" {
            return store.strings.text(.composerRuntimeLive)
        }
        return store.strings.text(.composerRuntimeOffline)
    }

    private var projectIconColor: Color {
        if activeProject == nil {
            return .secondary
        }
        return sendActiveBg
    }

    private func rowWeight(_ selected: Bool) -> Font.Weight {
        if selected {
            return .semibold
        }
        return .regular
    }

    private func selectedAccentOrSecondary(_ selected: Bool) -> Color {
        if selected {
            return sendActiveBg
        }
        return .secondary
    }

    private func selectedRowBg(_ selected: Bool, opacity: Double) -> Color {
        if selected {
            return Color.primary.opacity(opacity)
        }
        return Color.clear
    }

    private func engineButtonForeground(_ selected: Bool) -> Color {
        if selected {
            return sendActiveFg
        }
        return .primary
    }

    private func engineButtonBackground(_ selected: Bool) -> Color {
        if selected {
            return sendActiveBg
        }
        return Color.primary.opacity(0.05)
    }
}
