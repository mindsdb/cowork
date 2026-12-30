import AppKit
import ApplicationServices
import ComputerCore

/// Contract v1.10 (ENG-5836, voice only): a window moved, sized, tiled, minimized, restored, closed or
/// raised by its number, and a menu item pressed by its path. Cowork's own windows are never touched:
/// the desktop moves its widget windows itself.
enum WindowSteps {
    /// `window` {op, id, title?, x?, y?, width?, height?, side?} → {ok, op, frame?} or {ok: false, error}.
    static func run(_ params: [String: Any], owners: Set<pid_t>) -> [String: Any] {
        guard let op = WindowOp(rawValue: params["op"] as? String ?? "") else { return ["ok": false, "error": "bad_command"] }
        let id = params["id"] as? Int ?? 0
        guard let w = Desktops.everyWindow(most: 400).first(where: { $0.id == id }) else { return ["ok": false, "error": "no_such_window"] }
        if owners.contains(w.pid) { return ["ok": false, "error": "own_window"] }
        if !harnessGuard.allows(front: w.pid) { return ["ok": false, "error": "harness_blocked"] }
        guard let node = Desktops.axWindow(pid: w.pid, id: id, title: params["title"] as? String ?? w.title) else { return ["ok": false, "error": "no_such_window"] }
        let num = { (k: String) -> Double? in (params[k] as? NSNumber)?.doubleValue }
        switch op {
        case .minimize:
            return result(op, node.set(kAXMinimizedAttribute, kCFBooleanTrue), node)
        case .restore:
            let ok = node.set(kAXMinimizedAttribute, kCFBooleanFalse)
            node.perform(kAXRaiseAction)
            NSRunningApplication(processIdentifier: w.pid)?.activate(options: [])
            return result(op, ok, node)
        case .raise:
            let ok = node.perform(kAXRaiseAction)
            NSRunningApplication(processIdentifier: w.pid)?.activate(options: [])
            return result(op, ok, node)
        case .close:
            // The window's own close button: an app with unsaved work asks, as it does for a click.
            guard let button = node.node(kAXCloseButtonAttribute) else { return ["ok": false, "error": "not_settable"] }
            return ["ok": button.perform(kAXPressAction), "op": op.rawValue]
        case .move, .resize, .frame, .tile, .maximize:
            guard let current = node.frame else { return ["ok": false, "error": "not_settable"] }
            guard let to = op.frame(current: current, visible: visibleArea(around: current), x: num("x"), y: num("y"),
                                    width: num("width"), height: num("height"), side: params["side"] as? String) else { return ["ok": false, "error": "bad_command"] }
            guard node.isSettable(kAXPositionAttribute) || node.isSettable(kAXSizeAttribute) else { return ["ok": false, "error": "not_settable"] }
            var origin = to.origin
            var size = to.size
            // A Chromium browser with its page tree on (AXEnhancedUserInterface, which reading it turns on) animates
            // a frame change and drops the size: off while the frame is set, then back as it was.
            let app = AXNode.application(pid: w.pid)
            let enhanced = (app.attr("AXEnhancedUserInterface") as? Bool) == true
            if enhanced { app.set("AXEnhancedUserInterface", kCFBooleanFalse) }
            defer { if enhanced { app.set("AXEnhancedUserInterface", kCFBooleanTrue) } }
            // Position, size, then position again: a window clamped by its display settles where it was sent.
            if let p = AXValueCreate(.cgPoint, &origin) { node.set(kAXPositionAttribute, p) }
            if let s = AXValueCreate(.cgSize, &size) { node.set(kAXSizeAttribute, s) }
            if let p = AXValueCreate(.cgPoint, &origin) { node.set(kAXPositionAttribute, p) }
            // Done only when the window shows the frame it was sent (live eval: a window kept its size and the
            // step said it was moved to the left half).
            // An app may apply a frame a beat later (Chromium does): give it a moment, and send it once more.
            for attempt in 0..<6 {
                if let got = node.frame, WindowOp.settled(want: to, got: got) { break }
                Thread.sleep(forTimeInterval: 0.08)
                if attempt == 2 {
                    if let s = AXValueCreate(.cgSize, &size) { node.set(kAXSizeAttribute, s) }
                    if let p = AXValueCreate(.cgPoint, &origin) { node.set(kAXPositionAttribute, p) }
                }
            }
            if let got = node.frame, !WindowOp.settled(want: to, got: got) {
                var out = result(op, false, node)
                out["error"] = "not_applied"
                out["wanted"] = ["x": to.minX, "y": to.minY, "width": to.width, "height": to.height]
                return out
            }
            return result(op, true, node)
        }
    }

    private static func result(_ op: WindowOp, _ ok: Bool, _ node: AXNode) -> [String: Any] {
        var out: [String: Any] = ["ok": ok, "op": op.rawValue]
        if let f = node.frame { out["frame"] = ["x": f.minX, "y": f.minY, "width": f.width, "height": f.height] }
        return out
    }

    /// The usable area (no menu bar, no Dock) of the display holding the window's centre, in Quartz points.
    static func visibleArea(around frame: CGRect) -> CGRect {
        let primary = NSScreen.screens.first?.frame.height ?? 0
        let quartz = { (r: CGRect) in CGRect(x: r.minX, y: primary - r.maxY, width: r.width, height: r.height) }
        let centre = CGPoint(x: frame.midX, y: frame.midY)
        let screen = NSScreen.screens.first { quartz($0.frame).contains(centre) } ?? NSScreen.main ?? NSScreen.screens.first
        return screen.map { quartz($0.visibleFrame) } ?? frame
    }

    /// `menu` {path: [String]} → {ok, path} or {ok: false, error}: the front app's menu item, pressed.
    static func menu(_ params: [String: Any], owners: Set<pid_t>) -> [String: Any] {
        let path = (params["path"] as? [Any] ?? []).compactMap { $0 as? String }.prefix(6).map { String($0.prefix(80)) }
        guard !path.isEmpty, let app = NSWorkspace.shared.frontmostApplication else { return ["ok": false, "error": "bad_command"] }
        if owners.contains(app.processIdentifier) { return ["ok": false, "error": "own_window"] }
        if !harnessGuard.allows(front: app.processIdentifier) { return ["ok": false, "error": "harness_blocked"] }
        guard let bar = AXNode.application(pid: app.processIdentifier).node(kAXMenuBarAttribute) else { return ["ok": false, "error": "no_menu"] }
        // Each level's items: the bar's, then each chosen item's submenu.
        var levels: [[AXNode]] = [bar.children]
        let items = { (level: Int, chosen: [Int]) -> [String] in
            if level >= levels.count, let last = chosen.last, let parent = levels[level - 1][safe: last] {
                levels.append(parent.children.first?.children ?? [])
            }
            return (levels[safe: level] ?? []).map(\.title)
        }
        guard let chosen = menuPathIndexes(Array(path), titles: items), let leaf = levels[safe: chosen.count - 1]?[safe: chosen[chosen.count - 1]] else {
            return ["ok": false, "error": "element_missing"]
        }
        if !leaf.enabled { return ["ok": false, "error": "element_disabled"] }
        return ["ok": leaf.perform(kAXPressAction), "path": Array(path)]
    }
}

private extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
