import AppKit
import Foundation
import Observation
import WebKit

/// Strongly typed theme preference parsed once at the L0 bridge/JSON boundary.
enum SolirColorScheme: String, Codable, Equatable, Sendable {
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
}

/// Serializable projection pushed from `@solir/stave` to registered native macOS components.
struct SolirSessionProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let cli: String
    let projectId: String?
    let updatedAt: String?
    let pendingApproval: Bool
    let parentSessionId: String?
    let worktreePath: String?
    let branch: String?
    let worktreeMode: String?
    let running: Bool?
}

struct SolirProjectProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let dir: String
    let dirs: [String]?
    let branch: String
    let mainSessionId: String?
    let isGitRepo: Bool?
}

struct SolirApprovalProjection: Codable, Identifiable, Equatable, Sendable {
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

struct SolirWorkspaceTabProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let kind: String
    let title: String
    let targetId: String?
    let projectId: String?
    let sessionId: String?
    let pinned: Bool?
    let isPreview: Bool?
}

struct SolirWorktreeProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let projectId: String
    let path: String
    let branch: String
    let headSha: String
    let isMain: Bool
    let dirty: Bool
}

struct SolirDiffProjection: Codable, Identifiable, Equatable, Sendable {
    var id: String { path }
    let path: String
    let added: Int
    let deleted: Int
}

struct SolirFileProjection: Codable, Identifiable, Equatable, Sendable {
    var id: String { path }
    let path: String
    let name: String
    let kind: String
}

struct SolirP2PProjection: Codable, Equatable, Sendable {
    let transport: String
    let pqcHandshake: String
    let centralizedCloud: Bool
}

struct SolirSideChatMessageProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let role: String
    let content: String
    let streaming: Bool?
}

struct SolirSkillProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let desc: String
    let source: String
    let enabled: Bool
}

struct SolirMCPServerProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let sourceType: String
    let command: String?
    let url: String?
    let enabled: Bool
    let source: String?
}

struct SolirSessionThreadProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let cli: String
    let employeeName: String?
    let branch: String
    let status: String
    let diffSummary: String?
    let diffFileCount: Int
    let added: Int
    let deleted: Int
    let output: String?
    let prompt: String?
    let error: String?
    let updatedAt: String
}

struct SolirSessionMcpUsageProjection: Codable, Identifiable, Equatable, Sendable {
    var id: String { server }
    let server: String
    let callCount: Int
    let tools: [String]
    let hasError: Bool
    let active: Bool
    let mounted: Bool
}

struct SolirContextUsageProjection: Codable, Equatable, Sendable {
    let cli: String
    let model: String
    let inputTokens: Int
    let cachedTokens: Int
    let outputTokens: Int
    let usedTokens: Int
    let contextWindow: Int
    let source: String
}

struct SolirCLIProjection: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let found: Bool
    let defaultModel: String
    let models: [String]
    let defaultEffort: String
    let effortLevels: [String]
    let modelEffortLevels: [String: [String]]
}

struct SolirComposerQuoteProjection: Codable, Equatable, Sendable {
    let blockId: String
    let role: String
    let sourceLabel: String
    let text: String
    let nonce: Int
}

struct SolirHostProjection: Codable, Equatable, Sendable {
    var activeTab: String = "chat"
    var activeSessionId: String = ""
    var activeProjectId: String? = nil
    var selectedCli: String = "claude"
    var cliLocked: Bool? = nil
    var selectedModel: String = ""
    var selectedEffort: String = ""
    var contextUsage: SolirContextUsageProjection? = nil
    var composerDraftSeed: String? = nil
    var composerDraftNonce: Int? = nil
    var composerQuote: SolirComposerQuoteProjection? = nil
    var composerAttachments: [String] = []
    var composerMountedSkills: [String] = []
    var composerMountedMcps: [String] = []
    var themePreference: SolirColorScheme = .system
    var locale: String = SolirLocale.normalize(Locale.preferredLanguages.first ?? "en-US").rawValue
    var runtimeMode: String = "live"
    var sidebarOpenDesktop: Bool = true
    var workbenchOpen: Bool = true
    var workbenchTab: String = "diff"
    var sideChatOpen: Bool = false
    var activeApprovalModalId: String? = nil
    var hasWebModalOpen: Bool = false
    var isStreaming: Bool = false
    var adeMode: String? = nil
    var activeDestination: String? = nil
    var pinnedDestinations: [String]? = nil
    var reviewRailOpen: Bool? = nil
    var workspaceLayoutMode: String? = nil
    var workspaceTabs: [SolirWorkspaceTabProjection]? = nil
    var activeWorkspaceTabId: String? = nil
    var worktrees: [String: [SolirWorktreeProjection]]? = nil
    var activeWorktreePathByProjectId: [String: String]? = nil
    var unreadSessionIds: [String]? = nil
    var clis: [SolirCLIProjection] = []
    var sessions: [SolirSessionProjection] = []
    var projects: [SolirProjectProjection] = []
    var approvals: [SolirApprovalProjection] = []
    var diffs: [SolirDiffProjection] = []
    var files: [SolirFileProjection] = []
    var p2p: SolirP2PProjection = SolirP2PProjection(
        transport: "iroh-1.0-quic-p2p",
        pqcHandshake: "X25519+ML-KEM-1024",
        centralizedCloud: false
    )
    var sideChatMessages: [SolirSideChatMessageProjection]? = nil
    var skills: [SolirSkillProjection]? = nil
    var mcpServers: [SolirMCPServerProjection]? = nil
    var sessionThreads: [SolirSessionThreadProjection]? = nil
    var sessionMcpUsage: [SolirSessionMcpUsageProjection]? = nil
    var sessionToolCallCount: Int? = nil
}

struct InlineNativeSlotState: Identifiable, Equatable, Sendable {
    let id: String
    let componentId: String
    var rect: CGRect
}

/// Strongly typed component-channel message parsed once at the L0 `solirBridge` boundary.
enum SolirComponentMessage: Sendable {
    case i18nSync(SolirI18nSyncPacket)
    case projectionSync(SolirHostProjection)
    case slotMount(slotId: String, componentId: String, rect: CGRect)
    case slotUpdate(slotId: String, componentId: String?, rect: CGRect)
    case slotUnmount(slotId: String)

    static func parse(_ body: [String: Any]) -> SolirComponentMessage? {
        guard let op = body["op"] as? String else { return nil }
        switch op {
        case "i18n.sync":
            guard let packet = SolirI18nSyncPacket.parse(body) else { return nil }
            return .i18nSync(packet)
        case "projection.sync":
            guard let projObj = body["projection"],
                  let data = try? JSONSerialization.data(withJSONObject: projObj),
                  let decoded = try? JSONDecoder().decode(SolirHostProjection.self, from: data) else {
                return nil
            }
            return .projectionSync(decoded)
        case "slot.mount":
            guard let slotId = body["slotId"] as? String,
                  let rectDict = body["rect"] as? [String: Any] else { return nil }
            let componentId = (body["componentId"] as? String) ?? ""
            return .slotMount(slotId: slotId, componentId: componentId, rect: parseRect(rectDict))
        case "slot.update":
            guard let slotId = body["slotId"] as? String,
                  let rectDict = body["rect"] as? [String: Any] else { return nil }
            let componentId = body["componentId"] as? String
            return .slotUpdate(slotId: slotId, componentId: componentId, rect: parseRect(rectDict))
        case "slot.unmount":
            guard let slotId = body["slotId"] as? String else { return nil }
            return .slotUnmount(slotId: slotId)
        default:
            return nil
        }
    }

    private static func parseRect(_ dict: [String: Any]) -> CGRect {
        CGRect(
            x: (dict["x"] as? Double) ?? 0,
            y: (dict["y"] as? Double) ?? 0,
            width: (dict["width"] as? Double) ?? 0,
            height: (dict["height"] as? Double) ?? 0
        )
    }
}

/// Stave Native Component Registry & Bidirectional Bridge for macOS SwiftUI + WKWebView.
/// Components registered here are rendered natively by macOS 27 SwiftUI, while the embedded
/// `WKWebView` runs the single `@solir/stave` core and automatically hides its web fallbacks.
@MainActor
@Observable
final class SolirNativeComponentRegistry {
    private(set) var registeredComponentIds: [String] = []
    var projection = SolirHostProjection()
    var i18n = SolirI18nStore()
    var inlineSlots: [String: InlineNativeSlotState] = [:]
    weak var webView: WKWebView?
    private var lastConsumedDraftNonce: Int = 0

    init() {
        register("solir.sidebar")
        register("solir.toolbar")
        register("solir.inspector")
        register("solir.security-modal")
        register("solir.composer")
    }

    func register(_ componentId: String) {
        if !registeredComponentIds.contains(componentId) {
            registeredComponentIds.append(componentId)
        }
    }

    func unregister(_ componentId: String) {
        registeredComponentIds.removeAll { $0 == componentId }
    }

    func isRegistered(_ componentId: String) -> Bool {
        registeredComponentIds.contains(componentId)
    }

    var registeredIdsJSON: String {
        guard let data = try? JSONSerialization.data(withJSONObject: registeredComponentIds),
              let json = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return json
    }

    private var lastSafeInsets: (
        top: CGFloat,
        left: CGFloat,
        bottom: CGFloat,
        right: CGFloat,
        topbarLeading: CGFloat,
        topbarTrailing: CGFloat,
        projectTabbarHeight: CGFloat
    ) = (0, 266, 132, 0, 0, 104, 56)

    /// Pushes live floating-chrome safe-area insets into the 100% full-bleed WKWebView canvas
    /// so the React chat stream & composer respond smoothly as sidebar/workbench open or resize.
    func updateCanvasSafeAreaInsets(
        top: CGFloat,
        leading: CGFloat,
        bottom: CGFloat = 0,
        trailing: CGFloat,
        topbarLeading: CGFloat = 0,
        topbarTrailing: CGFloat = 0,
        projectTabbarHeight: CGFloat = 56
    ) {
        lastSafeInsets = (top, leading, bottom, trailing, topbarLeading, topbarTrailing, projectTabbarHeight)
        applySafeAreaInsetsToWebView()
    }

    func applySafeAreaInsetsToWebView() {
        let (t, l, b, r, tl, tr, th) = lastSafeInsets
        let js = """
        (function(){
          var root = document.documentElement;
          if (!root) return;
          root.style.setProperty('--solir-safe-top', '\(Int(round(t)))px');
          root.style.setProperty('--solir-safe-left', '\(Int(round(l)))px');
          root.style.setProperty('--solir-safe-right', '\(Int(round(r)))px');
          root.style.setProperty('--solir-safe-bottom', '\(Int(round(b)))px');
          root.style.setProperty('--solir-topbar-left-inset', '\(Int(round(tl)))px');
          root.style.setProperty('--solir-topbar-right-inset', '\(Int(round(tr)))px');
          root.style.setProperty('--solir-project-tabbar-height', '\(Int(round(th)))px');
        })();
        """
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Dispatches a strongly typed `@solir/stave` AppIntent straight into the single TS core.
    func dispatchIntent(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "if (window.solirDispatchIntent) { void window.solirDispatchIntent(\(json)); }"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    func consumePendingDraftSeed() -> String? {
        guard let nonce = projection.composerDraftNonce, nonce > lastConsumedDraftNonce else {
            return nil
        }
        lastConsumedDraftNonce = nonce
        return projection.composerDraftSeed
    }

    func applyNativeAppearance(for pref: SolirColorScheme) {
        NSApp.appearance = pref.appearanceName.flatMap(NSAppearance.init(named:))
    }

    /// Handles an already-parsed component message routed from `solirBridge` (`channel: "component"`).
    func handleComponentMessage(_ message: SolirComponentMessage) {
        switch message {
        case .i18nSync(let packet):
            i18n.applySync(packet)
        case .projectionSync(let decoded):
            let prevTheme = projection.themePreference
            projection = decoded
            if decoded.themePreference != prevTheme {
                applyNativeAppearance(for: decoded.themePreference)
            }
        case .slotMount(let slotId, let componentId, let rect):
            inlineSlots[slotId] = InlineNativeSlotState(id: slotId, componentId: componentId, rect: rect)
        case .slotUpdate(let slotId, let componentId, let rect):
            let resolvedComponentId = componentId ?? inlineSlots[slotId]?.componentId ?? ""
            inlineSlots[slotId] = InlineNativeSlotState(id: slotId, componentId: resolvedComponentId, rect: rect)
        case .slotUnmount(let slotId):
            inlineSlots.removeValue(forKey: slotId)
        }
    }
}
