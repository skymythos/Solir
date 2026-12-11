import AppKit
import Foundation
import Observation

enum SolirChromeColorScheme: String, Codable, Equatable, Sendable {
    case system
    case light
    case dark

    var appearanceName: NSAppearance.Name? {
        switch self {
        case .dark:
            return .darkAqua
        case .light:
            return .aqua
        case .system:
            return nil
        }
    }

    static func parse(_ raw: String?) -> SolirChromeColorScheme {
        guard let raw else {
            return .system
        }
        return SolirChromeColorScheme(rawValue: raw) ?? .system
    }
}

struct SolirMacChromeStrings: Equatable, Sendable {
    let locale: String
    private let table: [String]

    init(locale: String) {
        let normalized = SolirBundledI18n.normalizeLocale(locale)
        self.locale = normalized
        self.table = SolirBundledI18n.table(for: normalized)
    }

    func text(_ key: SolirTextKey, _ params: [String: String] = [:]) -> String {
        var value = table[key.rawValue]
        if params.isEmpty {
            return value
        }
        for (paramKey, paramValue) in params {
            value = value.replacingOccurrences(of: "{{\(paramKey)}}", with: paramValue)
        }
        return value
    }

    func countText(one: SolirTextKey, other: SolirTextKey, count: Int) -> String {
        let resolvedKey: SolirTextKey
        if count == 1 && locale == "en-US" {
            resolvedKey = one
        } else {
            resolvedKey = other
        }
        return text(resolvedKey, ["count": String(count)])
    }

    func effortLabel(_ level: String) -> String {
        switch level.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "minimal":
            return text(.composerEffortMinimal)
        case "low":
            return text(.composerEffortLow)
        case "medium":
            return text(.composerEffortMedium)
        case "high":
            return text(.composerEffortHigh)
        case "xhigh":
            return text(.composerEffortXhigh)
        case "max":
            return text(.composerEffortMax)
        case "auto":
            return text(.composerEffortAuto)
        case "":
            return text(.composerEffortDefault)
        default:
            return level
        }
    }
}

struct SolirChromeSession: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let cli: String
    let projectId: String?
    let updatedAt: String?
    let pendingApproval: Bool
}

struct SolirChromeProject: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let dir: String
    let dirs: [String]?
    let branch: String
    let isGitRepo: Bool?
}

struct SolirChromeApproval: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let taskId: String
    let sessionId: String?
    let title: String
    let action: String
    let impactScope: String
    let channel: String
    let riskLevel: String?
    let status: String
}

struct SolirChromeWorkspaceTab: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let kind: String
    let title: String
    let targetId: String?
    let projectId: String?
    let sessionId: String?
    let pinned: Bool?
    let isPreview: Bool?
}

struct SolirChromeWorktree: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let projectId: String
    let path: String
    let branch: String
    let headSha: String
    let isMain: Bool
    let dirty: Bool
}

struct SolirChromeDiff: Codable, Identifiable, Equatable, Sendable {
    var id: String { path }
    let path: String
    let added: Int
    let deleted: Int
}

struct SolirChromeCLI: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let found: Bool
    let defaultModel: String
    let models: [String]
    let defaultEffort: String
    let effortLevels: [String]
    let modelEffortLevels: [String: [String]]

    enum CodingKeys: String, CodingKey {
        case id
        case name
        case found
        case defaultModel
        case models
        case defaultEffort
        case effortLevels
        case modelEffortLevels
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? id
        found = try container.decodeIfPresent(Bool.self, forKey: .found) ?? false
        defaultModel = try container.decodeIfPresent(String.self, forKey: .defaultModel) ?? ""
        models = try container.decodeIfPresent([String].self, forKey: .models) ?? []
        defaultEffort = try container.decodeIfPresent(String.self, forKey: .defaultEffort) ?? ""
        effortLevels = try container.decodeIfPresent([String].self, forKey: .effortLevels) ?? []
        modelEffortLevels =
            try container.decodeIfPresent([String: [String]].self, forKey: .modelEffortLevels) ?? [:]
    }
}

struct SolirChromeSkill: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let desc: String
    let source: String
    let enabled: Bool
}

struct SolirChromeMCPServer: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let sourceType: String
    let command: String?
    let url: String?
    let enabled: Bool
    let source: String?
}

struct SolirChromeSessionThread: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let cli: String
    let employeeName: String?
    let branch: String?
    let status: String
    let diffSummary: String?
    let diffFileCount: Int?
    let added: Int?
    let deleted: Int?
}

struct SolirChromeSessionMcpUsage: Codable, Identifiable, Equatable, Sendable {
    var id: String { name }
    let name: String
    let count: Int
}

struct SolirChromeBrowserAnnotation: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let url: String
    let selector: String
    let tagName: String
    let textExcerpt: String
    let comment: String
}

struct SolirChromeProjection: Codable, Equatable, Sendable {
    var activeTab: String = "chat"
    var activeSessionId: String = ""
    var activeProjectId: String? = nil
    var selectedCli: String = "claude"
    var cliLocked: Bool = false
    var selectedModel: String = ""
    var selectedEffort: String = ""
    var composerAttachments: [String] = []
    var composerMountedSkills: [String] = []
    var composerMountedMcps: [String] = []
    var themePreference: SolirChromeColorScheme = .system
    var locale: String = SolirBundledI18n.normalizeLocale(Locale.preferredLanguages.first ?? "en-US")
    var runtimeMode: String = "live"
    var sidebarOpenDesktop: Bool = true
    var workbenchOpen: Bool = false
    var workbenchTab: String = "diff"
    var sideChatOpen: Bool = false
    var activeApprovalModalId: String? = nil
    var hasWebModalOpen: Bool = false
    var isStreaming: Bool = false
    var adeMode: String = "code"
    var activeDestination: String = "home"
    var pinnedDestinations: [String] = []
    var reviewRailOpen: Bool = false
    var workspaceLayoutMode: String = "chat"
    var workspaceTabs: [SolirChromeWorkspaceTab] = []
    var activeWorkspaceTabId: String? = nil
    var worktrees: [String: [SolirChromeWorktree]] = [:]
    var activeWorktreePathByProjectId: [String: String] = [:]
    var unreadSessionIds: [String] = []
    var sessions: [SolirChromeSession] = []
    var projects: [SolirChromeProject] = []
    var approvals: [SolirChromeApproval] = []
    var diffs: [SolirChromeDiff] = []
    var clis: [SolirChromeCLI] = []
    var skills: [SolirChromeSkill] = []
    var mcpServers: [SolirChromeMCPServer] = []
    var sessionThreads: [SolirChromeSessionThread] = []
    var sessionMcpUsage: [SolirChromeSessionMcpUsage] = []
    var browserAnnotationMode: Bool = false
    var browserAnnotations: [SolirChromeBrowserAnnotation] = []

    enum CodingKeys: String, CodingKey {
        case activeTab
        case activeSessionId
        case activeProjectId
        case selectedCli
        case cliLocked
        case selectedModel
        case selectedEffort
        case composerAttachments
        case composerMountedSkills
        case composerMountedMcps
        case themePreference
        case locale
        case runtimeMode
        case sidebarOpenDesktop
        case workbenchOpen
        case workbenchTab
        case sideChatOpen
        case activeApprovalModalId
        case hasWebModalOpen
        case isStreaming
        case adeMode
        case activeDestination
        case pinnedDestinations
        case reviewRailOpen
        case workspaceLayoutMode
        case workspaceTabs
        case activeWorkspaceTabId
        case worktrees
        case activeWorktreePathByProjectId
        case unreadSessionIds
        case sessions
        case projects
        case approvals
        case diffs
        case clis
        case skills
        case mcpServers
        case sessionThreads
        case sessionMcpUsage
        case browserAnnotationMode
        case browserAnnotations
    }

    init() {}

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let fallbackLocale = SolirBundledI18n.normalizeLocale(Locale.preferredLanguages.first ?? "en-US")
        activeTab = try container.decodeIfPresent(String.self, forKey: .activeTab) ?? "chat"
        activeSessionId = try container.decodeIfPresent(String.self, forKey: .activeSessionId) ?? ""
        activeProjectId = try container.decodeIfPresent(String.self, forKey: .activeProjectId)
        selectedCli = try container.decodeIfPresent(String.self, forKey: .selectedCli) ?? "claude"
        cliLocked = try container.decodeIfPresent(Bool.self, forKey: .cliLocked) ?? false
        selectedModel = try container.decodeIfPresent(String.self, forKey: .selectedModel) ?? ""
        selectedEffort = try container.decodeIfPresent(String.self, forKey: .selectedEffort) ?? ""
        composerAttachments =
            try container.decodeIfPresent([String].self, forKey: .composerAttachments) ?? []
        composerMountedSkills =
            try container.decodeIfPresent([String].self, forKey: .composerMountedSkills) ?? []
        composerMountedMcps =
            try container.decodeIfPresent([String].self, forKey: .composerMountedMcps) ?? []
        let rawTheme = try container.decodeIfPresent(String.self, forKey: .themePreference)
        themePreference = SolirChromeColorScheme.parse(rawTheme)
        let rawLocale = try container.decodeIfPresent(String.self, forKey: .locale) ?? fallbackLocale
        locale = SolirBundledI18n.normalizeLocale(rawLocale)
        runtimeMode = try container.decodeIfPresent(String.self, forKey: .runtimeMode) ?? "live"
        sidebarOpenDesktop = try container.decodeIfPresent(Bool.self, forKey: .sidebarOpenDesktop) ?? true
        workbenchOpen = try container.decodeIfPresent(Bool.self, forKey: .workbenchOpen) ?? false
        workbenchTab = try container.decodeIfPresent(String.self, forKey: .workbenchTab) ?? "diff"
        sideChatOpen = try container.decodeIfPresent(Bool.self, forKey: .sideChatOpen) ?? false
        activeApprovalModalId = try container.decodeIfPresent(String.self, forKey: .activeApprovalModalId)
        hasWebModalOpen = try container.decodeIfPresent(Bool.self, forKey: .hasWebModalOpen) ?? false
        isStreaming = try container.decodeIfPresent(Bool.self, forKey: .isStreaming) ?? false
        adeMode = try container.decodeIfPresent(String.self, forKey: .adeMode) ?? "code"
        activeDestination = try container.decodeIfPresent(String.self, forKey: .activeDestination) ?? "home"
        pinnedDestinations = try container.decodeIfPresent([String].self, forKey: .pinnedDestinations) ?? []
        reviewRailOpen = try container.decodeIfPresent(Bool.self, forKey: .reviewRailOpen) ?? false
        workspaceLayoutMode = try container.decodeIfPresent(String.self, forKey: .workspaceLayoutMode) ?? "chat"
        workspaceTabs = try container.decodeIfPresent([SolirChromeWorkspaceTab].self, forKey: .workspaceTabs) ?? []
        activeWorkspaceTabId = try container.decodeIfPresent(String.self, forKey: .activeWorkspaceTabId)
        worktrees = try container.decodeIfPresent([String: [SolirChromeWorktree]].self, forKey: .worktrees) ?? [:]
        activeWorktreePathByProjectId =
            try container.decodeIfPresent([String: String].self, forKey: .activeWorktreePathByProjectId) ?? [:]
        unreadSessionIds = try container.decodeIfPresent([String].self, forKey: .unreadSessionIds) ?? []
        sessions = try container.decodeIfPresent([SolirChromeSession].self, forKey: .sessions) ?? []
        projects = try container.decodeIfPresent([SolirChromeProject].self, forKey: .projects) ?? []
        approvals = try container.decodeIfPresent([SolirChromeApproval].self, forKey: .approvals) ?? []
        diffs = try container.decodeIfPresent([SolirChromeDiff].self, forKey: .diffs) ?? []
        clis = try container.decodeIfPresent([SolirChromeCLI].self, forKey: .clis) ?? []
        skills = try container.decodeIfPresent([SolirChromeSkill].self, forKey: .skills) ?? []
        mcpServers = try container.decodeIfPresent([SolirChromeMCPServer].self, forKey: .mcpServers) ?? []
        sessionThreads =
            try container.decodeIfPresent([SolirChromeSessionThread].self, forKey: .sessionThreads) ?? []
        sessionMcpUsage =
            try container.decodeIfPresent([SolirChromeSessionMcpUsage].self, forKey: .sessionMcpUsage) ?? []
        browserAnnotationMode =
            try container.decodeIfPresent(Bool.self, forKey: .browserAnnotationMode) ?? false
        browserAnnotations =
            try container.decodeIfPresent([SolirChromeBrowserAnnotation].self, forKey: .browserAnnotations) ?? []
    }
}

@MainActor
@Observable
final class SolirMacChromeStore {
    var projection = SolirChromeProjection()
    var strings = SolirMacChromeStrings(locale: Locale.preferredLanguages.first ?? "en-US")
    var searchText: String = ""
    var sidebarCollapsed: Bool = false
    var showQuickMenu: Bool = false
    var isCompactWindow: Bool = false

    @ObservationIgnored var onIntent: ((String) -> Void)?
    @ObservationIgnored var onProjectionUpdated: ((SolirChromeProjection, SolirChromeProjection) -> Void)?
    @ObservationIgnored var onSidebarToggleRequested: (() -> Void)?
    @ObservationIgnored var onQuickMenuVisibilityChanged: ((Bool) -> Void)?

    func dispatchIntent(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        onIntent?(json)
    }

    func applyProjectionJSON(_ json: String) -> Bool {
        guard let data = json.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(SolirChromeProjection.self, from: data) else {
            return false
        }
        let previous = projection
        if decoded == previous {
            return true
        }
        projection = decoded
        let normalizedLocale = SolirBundledI18n.normalizeLocale(decoded.locale)
        if strings.locale != normalizedLocale {
            strings = SolirMacChromeStrings(locale: normalizedLocale)
        }
        if decoded.activeTab != "chat" && showQuickMenu {
            setQuickMenuVisible(false)
        }
        onProjectionUpdated?(previous, decoded)
        return true
    }

    func setQuickMenuVisible(_ visible: Bool) {
        guard showQuickMenu != visible else {
            return
        }
        showQuickMenu = visible
        onQuickMenuVisibilityChanged?(visible)
    }

    func openDiffInCanvas(_ path: String) {
        if projection.activeTab != "chat" {
            dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        var tabPayload: [String: Any] = [
            "id": "diff:\(path)",
            "kind": "diff",
            "title": path,
            "targetId": path,
            "order": 0,
            "isPreview": true,
        ]
        if let activeProj = projection.activeProjectId {
            tabPayload["projectId"] = activeProj
        }
        var upsert: [String: Any] = [
            "kind": "workspaceTab.upsert",
            "tab": tabPayload,
            "activate": true,
        ]
        if projection.workspaceLayoutMode == "chat" {
            upsert["layoutMode"] = "split"
        }
        dispatchIntent(upsert)
        dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": "diff"])
    }

    func openWorkbenchSurface(tab: String) {
        setQuickMenuVisible(false)
        if projection.activeTab != "chat" {
            dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        if projection.workspaceLayoutMode != "split" {
            dispatchIntent(["kind": "workspace.setLayoutMode", "mode": "split"])
        }
        dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": tab])
    }

    func toggleWorkbenchSurface() {
        setQuickMenuVisible(false)
        if projection.sideChatOpen {
            dispatchIntent(["kind": "ui.toggleSideChat"])
            return
        }
        if projection.workspaceLayoutMode == "full" {
            dispatchIntent(["kind": "workspace.setLayoutMode", "mode": "split"])
            return
        }
        dispatchIntent(["kind": "ui.toggleWorkbench"])
    }
}
