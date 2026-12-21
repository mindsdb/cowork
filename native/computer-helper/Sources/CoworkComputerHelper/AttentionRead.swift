import AppKit
import ApplicationServices
import ComputerCore

/// `attention` (contract v1.9): where the person is looking while they speak.
/// Accessibility reads only, each with a short timeout; no capture, no input.
/// The clipboard's change count, never its contents.
enum AttentionRead {
    static func now(owners: Set<pid_t>) -> [String: Any] {
        let started = Date()
        let front = Apps.frontmost
        let pointer = CGEvent(source: nil)?.location
        var out: [String: Any] = [
            "front": front.map { ["app": $0.localizedName ?? "", "bundle": $0.bundleIdentifier ?? "", "pid": $0.processIdentifier,
                                  "own": owners.contains($0.processIdentifier)] as [String: Any] }.orNull,
            "pointer": pointer.map { ["x": Double($0.x), "y": Double($0.y)] }.orNull,
            "space": Desktops.active().map { NSNumber(value: $0) } ?? NSNull(),
            "clipboard_count": NSPasteboard.general.changeCount,
        ]
        if AXIsProcessTrusted() {
            if let app = front, !owners.contains(app.processIdentifier) {
                let ax = AXNode.application(pid: app.processIdentifier)
                AXUIElementSetMessagingTimeout(ax.element, 0.1)
                if let win = ax.node(kAXFocusedWindowAttribute) {
                    var window: [String: Any] = ["title": ElementNaming.capped(win.title), "id": Desktops.windowNumber(win) ?? NSNull()]
                    // ENG-5836 (teach): the page or file it shows, where the app says (AXDocument), for an anchor.
                    if let doc = win.string(kAXDocumentAttribute), !doc.isEmpty { window["url"] = String(doc.prefix(500)) }
                    out["window"] = window
                }
                if let f = ax.focused { out["focused"] = describe(f, selection: true) }
            }
            if let p = pointer {
                let wide = AXUIElementCreateSystemWide()
                AXUIElementSetMessagingTimeout(wide, 0.1)
                var hit: AXUIElement?
                if AXUIElementCopyElementAtPosition(wide, Float(p.x), Float(p.y), &hit) == .success, let h = hit {
                    let node = AXNode(h)
                    if !owners.contains(node.pid) {
                        var under = describe(node, selection: false)
                        under["app"] = NSRunningApplication(processIdentifier: node.pid)?.localizedName ?? ""
                        under["pid"] = node.pid
                        if let w = node.node(kAXWindowAttribute) { under["window_id"] = Desktops.windowNumber(w) ?? NSNull() }
                        // ENG-5836 (teach): where it is on screen, for an anchor's crop.
                        if let f = node.frame { under["bounds"] = ["x": Double(f.minX), "y": Double(f.minY), "width": Double(f.width), "height": Double(f.height)] }
                        out["under_pointer"] = under
                    }
                }
            }
        }
        out["ms"] = Int(Date().timeIntervalSince(started) * 1000)
        return out
    }

    private static func describe(_ node: AXNode, selection: Bool) -> [String: Any] {
        let a = node.batch([kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXIdentifierAttribute])
        var range: (Int, Int)?
        if selection, let v = node.attr(kAXSelectedTextRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID() {
            var r = CFRange()
            if AXValueGetValue(v as! AXValue, .cfRange, &r) { range = (r.location, r.length) }
        }
        return Attention.element(role: a.string(kAXRoleAttribute), subrole: a.string(kAXSubroleAttribute), title: a.string(kAXTitleAttribute),
                                 label: a.string(kAXDescriptionAttribute), placeholder: a.string("AXPlaceholderValue"),
                                 identifier: a.string(kAXIdentifierAttribute),
                                 selection: selection ? node.string(kAXSelectedTextAttribute) : nil, range: range)
    }
}
