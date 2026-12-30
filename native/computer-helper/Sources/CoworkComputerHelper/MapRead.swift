import AppKit
import ApplicationServices
import ComputerCore

/// computer-map.1's window read (contract v1.13, `map_window`): one app's focused window as a flat list of
/// Accessibility nodes, each with its parent, and the app's menu bar by path. Main builds the map from it
/// (structure, panes, scroll ranges, elements with stable refs); this side only reads, never acts.
///
/// - level 1: the window's structure (split groups, toolbars, tab groups and their tabs, outlines, lists,
///   tables, scroll areas, sheets, dialogs, popovers, web areas) and the focused element.
/// - level 2: also every element with a name, a value or an action, with the actions it takes and the
///   attributes it lets set.
/// - `root`: a key path from an earlier read; only that subtree is read again (an incremental refresh).
/// - `structure_only`: roles, frames and counts alone, no titles, labels or values (a census).
/// Password fields, and what is under them, are never listed.
enum MapRead {
    static let structural: Set<String> = [
        "AXWindow", "AXSplitGroup", "AXToolbar", "AXTabGroup", "AXOutline", "AXList", "AXTable", "AXBrowser",
        "AXScrollArea", "AXSheet", "AXDialog", "AXPopover", "AXWebArea", "AXGroup", "AXMenuBar", "AXRadioGroup",
        "AXSplitter", "AXLayoutArea", "AXDrawer",
    ]
    static let attributes: [String] = [
        kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute,
        kAXValueAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXSelectedAttribute,
        kAXChildrenAttribute, "AXPlaceholderValue", kAXFocusedAttribute, "AXURL",
    ]
    /// Attributes a step may set, asked of each listed element at level 2.
    static let settableAsked: [String] = [kAXValueAttribute, kAXSelectedAttribute, kAXFocusedAttribute, kAXSelectedTextRangeAttribute]

    static func run(_ p: [String: Any], owners: Set<pid_t>) -> [String: Any] {
        let started = Date()
        guard let pid = (p["pid"] as? NSNumber).map({ pid_t($0.int32Value) }), pid > 0 else { return ["error": "map_window needs pid"] }
        if owners.contains(pid) { return ["error": "own_app"] }
        let level = min(2, max(1, (p["level"] as? Int) ?? 1))
        let census = p["structure_only"] as? Bool == true
        let maxNodes = min(6000, max(50, (p["max_nodes"] as? Int) ?? 2500))
        let deadline = min(4.0, max(0.1, Double((p["deadline_ms"] as? Int) ?? 1200) / 1000))
        let wanted = (p["window_title"] as? String) ?? ""
        let root = (p["root"] as? [String]) ?? []
        // `text_max`: how much of each title, label and value to keep (computer-api.1's read of a list: a message's
        // text whole, up to 2000); 60 by default.
        let textMax = min(2000, max(ElementNaming.textLimit, (p["text_max"] as? Int) ?? ElementNaming.textLimit))
        let cap: (String) -> String = { ElementNaming.capped($0, limit: textMax) }
        // `terminal_tail`: a terminal's text area also gives its buffer's last lines (`lines`), read by range from
        // its visible end (its value is the whole scrollback, capped from its start): what a send's reply printed.
        let terminalTail = p["terminal_tail"] as? Bool == true
            && TerminalText.isTerminal(bundle: NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "")
        if ManualAccessibility.enable(pid) { ManualAccessibility.settle(pid) }
        let app = AXNode.application(pid: pid)
        let windows = app.windowsFocusedFirst
        // The window the person works in: never a tiny or off-screen helper window (an app's untitled 160x60 one),
        // unless it is all there is.
        let real = windows.first { w in
            guard let f = w.frame else { return false }
            return f.width >= 200 && f.height >= 120 && Displays.all().contains { d in
                CGRect(x: d.x, y: d.y, width: d.widthPt, height: d.heightPt).intersects(f)
            }
        }
        guard var window = real ?? windows.first else { return ["nodes": [], "menus": [], "truncated": false, "ms": 0, "error": "no_window"] }
        if !wanted.isEmpty, let named = windows.first(where: { $0.title == wanted }) { window = named }
        let focusedElement = app.focused?.element

        var nodes: [[String: Any]] = []
        var cut = false
        // (node, parent index, key path, inside a password field)
        var start: [(AXNode, Int, [String])] = [(window, -1, [key(of: window.batch(attributes))])]
        if !root.isEmpty, let found = find(root, from: window) { start = [(found, -1, root)] }
        // Sheets, dialogs and popovers that float off the app: walked too, after the window.
        for kid in app.children where ElementNaming.layer(role: kid.role, subrole: kid.subrole) != nil {
            start.append((kid, -1, [key(of: kid.batch(attributes))]))
        }
        var stack = start.reversed().map { $0 }
        while let (n, parent, path) = stack.popLast() {
            if nodes.count >= maxNodes || Date().timeIntervalSince(started) > deadline { cut = true; break }
            let a = n.batch(attributes)
            let role = a.string(kAXRoleAttribute)
            let subrole = a.string(kAXSubroleAttribute)
            if ElementNaming.isSecure(role: role, subrole: subrole) { continue }
            let focused = focusedElement.map { CFEqual($0, n.element) } ?? false
            let isStructural = structural.contains(role) || ElementNaming.layer(role: role, subrole: subrole) != nil
            let title = a.string(kAXTitleAttribute), label = a.string(kAXDescriptionAttribute)
            let value = a.optionalString(kAXValueAttribute).map(cap)
            let named = !title.isEmpty || !label.isEmpty || !(value ?? "").isEmpty
            let actions = level == 2 ? n.actions : []
            let listed = isStructural || focused || role == "AXTab" || (role == "AXRadioButton" && level == 1 && parentIsTabs(nodes, parent))
                || (level == 2 && (named || !actions.isEmpty))
            var index = parent
            if listed {
                var row: [String: Any] = ["k": path, "p": parent, "role": role]
                if !subrole.isEmpty { row["subrole"] = subrole }
                if !census {
                    if !title.isEmpty { row["title"] = cap(title) }
                    if !label.isEmpty { row["label"] = cap(label) }
                    let placeholder = a.string("AXPlaceholderValue")
                    if !placeholder.isEmpty { row["placeholder"] = ElementNaming.capped(placeholder) }
                    let ident = a.string(kAXIdentifierAttribute)
                    if !ident.isEmpty, !ident.hasPrefix("_NS:") { row["ident"] = ElementNaming.capped(ident) }
                    if let value, !value.isEmpty, role != "AXScrollBar" { row["value"] = value }
                    if terminalTail, role == "AXTextArea" {
                        let (lines, linesCut) = TerminalReader.tail(n)
                        if !lines.isEmpty { row["lines"] = lines; if linesCut { row["lines_cut"] = true } }
                    }
                    // A link's address, and a web page's (copy_link): only web http(s) and mail addresses.
                    if level == 2, role == "AXLink" || role == "AXWebArea", let url = (a.values["AXURL"] as? URL)?.absoluteString,
                       url.hasPrefix("http://") || url.hasPrefix("https://") || url.hasPrefix("mailto:") {
                        row["url"] = String(url.prefix(2000))
                    }
                }
                if let f = a.frame { row["frame"] = [Double(f.minX), Double(f.minY), Double(f.width), Double(f.height)].map { $0.rounded() } }
                if !a.enabled { row["enabled"] = false }
                if focused { row["focused"] = true }
                if (a.values[kAXSelectedAttribute] as? Bool) == true { row["selected"] = true }
                if level == 2, !actions.isEmpty { row["actions"] = actions }
                if level == 2, !isStructural {
                    let settable = settableAsked.filter { n.isSettable($0) }
                    if !settable.isEmpty { row["settable"] = settable }
                }
                if role == "AXScrollArea" {
                    for (bar, name) in [(kAXVerticalScrollBarAttribute, "scroll_v"), (kAXHorizontalScrollBarAttribute, "scroll_h")] {
                        if let b = n.node(bar), let v = b.attr(kAXValueAttribute) as? NSNumber { row[name] = (v.doubleValue * 1000).rounded() / 1000 }
                    }
                }
                if ["AXOutline", "AXList", "AXTable", "AXBrowser"].contains(role) {
                    row["rows"] = count(n, kAXRowsAttribute)
                    row["visible_rows"] = count(n, kAXVisibleRowsAttribute)
                }
                row["children"] = (a.values[kAXChildrenAttribute] as? [AXUIElement])?.count ?? 0
                index = nodes.count
                nodes.append(row)
            }
            // A text field's inside is its text, not structure; a password field's is never read.
            if AXNode.textRoles.contains(role) { continue }
            let kids = a.children
            var seen: [String: Int] = [:]
            var next: [(AXNode, Int, [String])] = []
            for kid in kids {
                let ka = kid.batch([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute])
                let base = key(of: ka)
                let i = seen[base, default: 0]
                seen[base] = i + 1
                next.append((kid, index, path + [i == 0 ? base : "\(base)#\(i)"]))
            }
            stack.append(contentsOf: next.reversed())
        }
        let menus = census ? [] : menuLeaves(app, depth: min(3, max(0, (p["menu_depth"] as? Int) ?? 2)), most: 300,
                                             path: (p["menu_path"] as? [String]) ?? [])
        return ["nodes": nodes, "menus": menus, "truncated": cut, "window_title": census ? "" : window.title,
                "ms": Int(Date().timeIntervalSince(started) * 1000)]
    }

    /// A node's key among its siblings: role, then its identifier, title or label.
    static func key(of a: AXAttrs) -> String {
        let role = a.string(kAXRoleAttribute)
        let ident = a.string(kAXIdentifierAttribute)
        let name = !ident.isEmpty && !ident.hasPrefix("_NS:") ? ident : !a.string(kAXTitleAttribute).isEmpty ? a.string(kAXTitleAttribute) : a.string(kAXDescriptionAttribute)
        return MapKeys.key(role: role, name: name)
    }

    /// The node a key path names, under `window` (the path's first key is the window's own).
    static func find(_ path: [String], from window: AXNode) -> AXNode? {
        var at = window
        for k in path.dropFirst() {
            var seen: [String: Int] = [:]
            var hit: AXNode?
            for kid in at.children {
                let base = key(of: kid.batch([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute]))
                let i = seen[base, default: 0]
                seen[base] = i + 1
                if (i == 0 ? base : "\(base)#\(i)") == k { hit = kid; break }
            }
            guard let next = hit else { return nil }
            at = next
        }
        return at
    }

    private static func parentIsTabs(_ nodes: [[String: Any]], _ parent: Int) -> Bool {
        parent >= 0 && parent < nodes.count && (nodes[parent]["role"] as? String) == "AXTabGroup"
    }

    private static func count(_ n: AXNode, _ attribute: String) -> Int {
        var c: CFIndex = 0
        return AXUIElementGetAttributeValueCount(n.element, attribute as CFString, &c) == .success ? c : -1
    }

    /// The menu bar's items by path, depth first: top level always, then their menus to `depth`, at most `most`.
    /// `path` reads only that branch (a lazy expand). Menus are read closed: nothing opens on screen.
    static func menuLeaves(_ app: AXNode, depth: Int, most: Int, path: [String]) -> [[String: Any]] {
        guard let bar = app.node(kAXMenuBarAttribute) else { return [] }
        var out: [[String: Any]] = []
        func walk(_ items: [AXNode], _ above: [String], _ left: Int) {
            for item in items where out.count < most {
                let a = item.batch([kAXTitleAttribute, kAXEnabledAttribute, kAXChildrenAttribute, kAXRoleAttribute, "AXMenuItemCmdChar", "AXMenuItemCmdModifiers", "AXMenuItemMarkChar"])
                let title = a.string(kAXTitleAttribute)
                if title.isEmpty { continue }
                let here = above + [ElementNaming.capped(title)]
                if !path.isEmpty, !here.elementsEqual(path.prefix(here.count)), here.count <= path.count { continue }
                let menu = a.children.first
                let sub = menu?.children ?? []
                var row: [String: Any] = ["path": here, "enabled": a.enabled]
                let char = a.string("AXMenuItemCmdChar")
                if !char.isEmpty { row["shortcut"] = MapKeys.shortcut(char: char, modifiers: (a.values["AXMenuItemCmdModifiers"] as? NSNumber)?.intValue ?? 0) }
                if !a.string("AXMenuItemMarkChar").isEmpty { row["checked"] = true }
                if !sub.isEmpty { row["submenu"] = true }
                out.append(row)
                if left > 0, !sub.isEmpty { walk(sub, here, left - 1) }
            }
        }
        // The Apple menu is the system's, not the app's.
        walk(Array(bar.children.dropFirst()), [], max(depth, path.count))
        return out
    }
}
