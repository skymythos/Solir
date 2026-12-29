import AppKit

typealias TrayActionCallback = @convention(c) (UnsafePointer<CChar>) -> Void

private struct TrayEntryPayload: Decodable {
    let separator: Bool
    let itemId: String
    let label: String
    let enabled: Bool
    let checked: Bool
    let shortcutKey: String
}

@MainActor
private final class SolirTrayMenuController: NSObject, NSMenuDelegate {
    private var menuOpen = false
    private weak var boundStatusItem: NSStatusItem?
    private var pendingMenu: NSMenu?
    private var actionCallback: TrayActionCallback?

    func apply(statusItem: NSStatusItem, entries: [TrayEntryPayload], callback: TrayActionCallback?) {
        boundStatusItem = statusItem
        actionCallback = callback
        stripLegacyClickTargets(statusItem)
        let menu = buildMenu(entries: entries)
        if menuOpen {
            pendingMenu = menu
            return
        }
        pendingMenu = nil
        statusItem.menu = menu
    }

    func menuWillOpen(_ menu: NSMenu) {
        menuOpen = true
    }

    func menuDidClose(_ menu: NSMenu) {
        menuOpen = false
        guard let nextMenu = pendingMenu else { return }
        pendingMenu = nil
        boundStatusItem?.menu = nextMenu
    }

    @objc(handleMenuItem:) func handleMenuItem(_ sender: NSMenuItem) {
        guard let callback = actionCallback else { return }
        guard let itemId = sender.representedObject as? String else { return }
        itemId.withCString { ptr in
            callback(ptr)
        }
    }

    private func stripLegacyClickTargets(_ statusItem: NSStatusItem) {
        guard let button = statusItem.button else { return }
        for subview in Array(button.subviews) {
            if String(describing: type(of: subview)).contains("TaoTrayTarget") {
                subview.removeFromSuperview()
            }
        }
    }

    private func buildMenu(entries: [TrayEntryPayload]) -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.delegate = self
        for entry in entries {
            if entry.separator {
                menu.addItem(.separator())
                continue
            }
            let item = NSMenuItem(
                title: entry.label,
                action: nil,
                keyEquivalent: entry.shortcutKey
            )
            if !entry.shortcutKey.isEmpty {
                item.keyEquivalentModifierMask = .command
            }
            item.isEnabled = entry.enabled
            if entry.checked {
                item.state = .on
            }
            if entry.enabled {
                item.target = self
                item.action = NSSelectorFromString("handleMenuItem:")
                item.representedObject = entry.itemId as NSString
            }
            menu.addItem(item)
        }
        return menu
    }
}

@MainActor
private let solirTrayMenuController = SolirTrayMenuController()

@_cdecl("solir_macos_tray_apply_menu")
func solirMacosTrayApplyMenu(
    _ statusItemPtr: UnsafeRawPointer?,
    _ entriesJsonPtr: UnsafePointer<CChar>?,
    _ callback: TrayActionCallback?
) {
    guard let statusItemPtr else { return }
    guard let entriesJsonPtr else { return }
    let data = Data(String(cString: entriesJsonPtr).utf8)
    guard let entries = try? JSONDecoder().decode([TrayEntryPayload].self, from: data) else {
        return
    }
    let statusItem = Unmanaged<NSStatusItem>.fromOpaque(statusItemPtr).takeUnretainedValue()
    MainActor.assumeIsolated {
        solirTrayMenuController.apply(statusItem: statusItem, entries: entries, callback: callback)
    }
}
