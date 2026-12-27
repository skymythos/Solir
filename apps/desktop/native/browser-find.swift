import WebKit

private let matchLimit = 10000

private let selectionOrdinal = #"""
const elementLimit = 15000;
const visibleTextLimit = 1048576;
const walkUnitLimit = 2097152;
const walkBudgetMs = 20;
const body = document.body;
const selection = getSelection();
if (!body || window.frames.length || selection?.rangeCount !== 1 || selection.isCollapsed) return null;
const range = selection.getRangeAt(0);
if (range.startContainer !== range.endContainer || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
function fold(text) {
    if (sensitive) return text;
    return text.toLowerCase();
}
const needle = fold(query);
if (!needle || fold(selection.toString()) !== needle || body.getElementsByTagName("*").length > elementLimit) return null;
const start = performance.now();
const visible = body.innerText;
if (visible.length > visibleTextLimit) return null;
const expected = fold(visible).split(needle, matchLimit + 2).length - 1;
if (!expected || expected > matchLimit) return null;
const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
const box = document.createRange();
let active = 0;
let total = 0;
let units = 0;
while (walker.nextNode()) {
    const node = walker.currentNode;
    units += node.length;
    if (units > walkUnitLimit || performance.now() - start > walkBudgetMs) return null;
    const text = fold(node.data);
    let offset = text.indexOf(needle);
    if (offset < 0) continue;
    if (getComputedStyle(node.parentElement).visibility !== "visible") continue;
    box.selectNodeContents(node);
    if (!box.getClientRects().length) continue;
    let selected = -1;
    if (node === range.startContainer) selected = fold(node.substringData(0, range.startOffset)).length;
    while (offset >= 0) {
        if (++total > expected) return null;
        if (offset === selected) active = total;
        offset = text.indexOf(needle, offset + needle.length);
    }
}
if (!active || total !== expected) return null;
return {active, total};
"""#

extension WKWebView {
    @MainActor
    func solirFindOrdinal(_ query: String, sensitive: Bool, world: WKContentWorld, completion: @escaping @MainActor ([String: Int]) -> Void) {
        callAsyncJavaScript(selectionOrdinal, arguments: ["query": query, "sensitive": sensitive, "matchLimit": matchLimit], in: nil, in: world) { result in
            guard case .success(let raw) = result, let pair = raw as? [String: Int],
                  let total = pair["total"], let active = pair["active"], total > 0, total <= matchLimit, active > 0, active <= total
            else { return completion([:]) }
            completion(["active": active, "total": total])
        }
    }
}
