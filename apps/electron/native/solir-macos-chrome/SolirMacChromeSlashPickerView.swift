import SwiftUI

enum SolirChromeSlashItem: Identifiable, Equatable {
    case skill(SolirChromeSkill)
    case mcp(SolirChromeMCPServer)

    var id: String {
        switch self {
        case .skill(let s):
            return "skill:\(s.id)"
        case .mcp(let m):
            return "mcp:\(m.id)"
        }
    }
}

enum SolirChromeSlashQueryParser {
    static func extractTrailingQuery(from draft: String) -> String? {
        guard let slashIdx = draft.lastIndex(of: "/") else {
            return nil
        }
        if slashIdx > draft.startIndex {
            let prevChar = draft[draft.index(before: slashIdx)]
            if !prevChar.isWhitespace && !prevChar.isNewline {
                return nil
            }
        }
        let afterSlash = String(draft[draft.index(after: slashIdx)...])
        if afterSlash.contains(where: { $0.isWhitespace || $0.isNewline }) {
            return nil
        }
        return afterSlash
    }

    static func stripTrailingSlashToken(from draft: String) -> String {
        guard let slashIdx = draft.lastIndex(of: "/"),
              extractTrailingQuery(from: draft) != nil else {
            return draft
        }
        return String(draft[..<slashIdx])
    }

    static func filteredItems(
        query: String,
        skills: [SolirChromeSkill],
        mcps: [SolirChromeMCPServer]
    ) -> [SolirChromeSlashItem] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let matchedSkills = skills
            .filter { $0.enabled }
            .filter { q.isEmpty || $0.name.lowercased().contains(q) || $0.desc.lowercased().contains(q) }
            .map { SolirChromeSlashItem.skill($0) }
        let matchedMcps = mcps
            .filter { $0.enabled }
            .filter {
                q.isEmpty
                    || $0.name.lowercased().contains(q)
                    || ($0.source ?? "").lowercased().contains(q)
                    || ($0.command ?? "").lowercased().contains(q)
            }
            .map { SolirChromeSlashItem.mcp($0) }
        return matchedSkills + matchedMcps
    }
}

struct SolirMacChromeSlashPickerView: View {
    @Bindable var store: SolirMacChromeStore
    let query: String
    let items: [SolirChromeSlashItem]
    @Binding var selectedIndex: Int
    let accentColor: Color
    let onSelect: (SolirChromeSlashItem) -> Void
    let onDismiss: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var hoveredID: String?

    private var skillItems: [(idx: Int, skill: SolirChromeSkill)] {
        items.enumerated().compactMap { offset, item in
            if case .skill(let s) = item {
                return (offset, s)
            }
            return nil
        }
    }

    private var mcpItems: [(idx: Int, mcp: SolirChromeMCPServer)] {
        items.enumerated().compactMap { offset, item in
            if case .mcp(let m) = item {
                return (offset, m)
            }
            return nil
        }
    }

    private var cardBg: Color {
        if colorScheme == .dark {
            return Color(red: 28 / 255, green: 28 / 255, blue: 31 / 255).opacity(0.96)
        }
        return Color(red: 252 / 255, green: 249 / 255, blue: 244 / 255).opacity(0.97)
    }

    private var borderStroke: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.11)
        }
        return Color.black.opacity(0.09)
    }

    private var cardShadowOpacity: Double {
        if colorScheme == .dark {
            return 0.36
        }
        return 0.14
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)

        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "slash.circle")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text(store.strings.text(.composerSlashTitle))
                    .font(.system(size: 12, weight: .semibold))
                if !query.isEmpty {
                    Text("/\(query)")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                }
                Spacer()
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)

            Divider()

            if items.isEmpty {
                VStack(spacing: 4) {
                    Text(store.strings.text(.composerSlashEmpty))
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
            } else {
                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(alignment: .leading, spacing: 2) {
                            if !skillItems.isEmpty {
                                sectionHeader(store.strings.text(.composerSlashSkillsSection), count: skillItems.count)
                                ForEach(skillItems, id: \.skill.id) { entry in
                                    let mounted = store.projection.composerMountedSkills.contains(entry.skill.name)
                                    rowView(
                                        itemID: "skill:\(entry.skill.id)",
                                        index: entry.idx,
                                        icon: "sparkles",
                                        title: entry.skill.name,
                                        subtitle: entry.skill.desc,
                                        tag: entry.skill.source,
                                        mounted: mounted,
                                        item: .skill(entry.skill)
                                    )
                                }
                            }

                            if !mcpItems.isEmpty {
                                sectionHeader(store.strings.text(.composerSlashMcpsSection), count: mcpItems.count)
                                    .padding(.top, mcpSectionTopPadding)
                                ForEach(mcpItems, id: \.mcp.id) { entry in
                                    let mounted = store.projection.composerMountedMcps.contains(entry.mcp.name)
                                    let detail = entry.mcp.url ?? entry.mcp.command ?? entry.mcp.sourceType
                                    rowView(
                                        itemID: "mcp:\(entry.mcp.id)",
                                        index: entry.idx,
                                        icon: "puzzlepiece.extension",
                                        title: entry.mcp.name,
                                        subtitle: detail,
                                        tag: entry.mcp.source ?? entry.mcp.sourceType,
                                        mounted: mounted,
                                        item: .mcp(entry.mcp)
                                    )
                                }
                            }
                        }
                        .padding(6)
                    }
                    .frame(maxHeight: 240)
                    .onChange(of: selectedIndex) { _, idx in
                        if idx >= 0 && idx < items.count {
                            proxy.scrollTo(items[idx].id, anchor: .center)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: 520)
        .background(cardBg, in: shape)
        .overlay(shape.stroke(borderStroke, lineWidth: 1))
        .shadow(color: .black.opacity(cardShadowOpacity), radius: 18, y: 6)
    }

    private var mcpSectionTopPadding: CGFloat {
        if skillItems.isEmpty {
            return 0
        }
        return 6
    }

    private func sectionHeader(_ title: String, count: Int) -> some View {
        HStack {
            Text(title)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(.secondary)
            Spacer()
            Text("\(count)")
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
    }

    private func rowView(
        itemID: String,
        index: Int,
        icon: String,
        title: String,
        subtitle: String,
        tag: String,
        mounted: Bool,
        item: SolirChromeSlashItem
    ) -> some View {
        let isFocused = index == selectedIndex
        let isHovered = hoveredID == itemID

        return Button {
            onSelect(item)
        } label: {
            HStack(spacing: 9) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(mountedIconColor(mounted: mounted))
                    .frame(width: 18)

                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: 12.5, weight: rowTitleWeight(mounted: mounted, focused: isFocused)))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 8)

                if !tag.isEmpty {
                    Text(tag)
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.primary.opacity(0.05), in: Capsule())
                }

                Image(systemName: mountedStatusIcon(mounted: mounted))
                    .font(.system(size: 13))
                    .foregroundStyle(mountedStatusColor(mounted: mounted))
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .background(
                rowBackground(highlighted: isFocused || isHovered),
                in: RoundedRectangle(cornerRadius: 9, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .id(itemID)
        .onHover { inside in
            if inside {
                hoveredID = itemID
            } else if hoveredID == itemID {
                hoveredID = nil
            }
        }
    }

    private func mountedIconColor(mounted: Bool) -> Color {
        if mounted {
            return accentColor
        }
        return .secondary
    }

    private func rowTitleWeight(mounted: Bool, focused: Bool) -> Font.Weight {
        if mounted || focused {
            return .semibold
        }
        return .medium
    }

    private func mountedStatusIcon(mounted: Bool) -> String {
        if mounted {
            return "checkmark.circle.fill"
        }
        return "plus.circle"
    }

    private func mountedStatusColor(mounted: Bool) -> Color {
        if mounted {
            return Color.green
        }
        return Color.secondary.opacity(0.55)
    }

    private func rowBackground(highlighted: Bool) -> Color {
        if highlighted {
            return Color.primary.opacity(0.08)
        }
        return Color.clear
    }
}
