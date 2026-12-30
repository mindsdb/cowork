// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import ComputerCore

/// Reads one app's element table for one frame. Password fields and what is
/// under them are never listed; elements whose top-left is off the frame are
/// skipped. Open menus, popovers, sheets and dialogs are walked first so the
/// caps never cut them.
enum ElementReader {
    static let roles: Set<String> = AXNode.textRoles.union(AXNode.pressRoles).union([
        "AXStaticText", "AXCell", "AXRow", "AXImage", "AXSlider", "AXIncrementor",
    ])
    static let actionable: Set<String> = AXNode.textRoles.union(AXNode.pressRoles).union(["AXCell", "AXRow", "AXSlider"])
    /// What the walk reads of every node, in one round trip each.
    static let walkAttributes: [String] = [
        kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute,
        kAXDescriptionAttribute, "AXPlaceholderValue", kAXIdentifierAttribute, kAXValueAttribute, kAXEnabledAttribute,
    ]

    /// A terminal's walk: its text area's value is the whole buffer, read
    /// apart (TerminalReader), never in the batch.
    static let terminalWalkAttributes: [String] = walkAttributes.filter { $0 != kAXValueAttribute }

    /// How many unnamed controls a read names by the text inside them: past
    /// them a long list's rows cost more than they are worth.
    static let maxInnerNames = 60

    /// A row's, a cell's or an unnamed button's name: the first text inside
    /// it (a static text's or a field's value or title, an image's
    /// description), up to `depth` levels down.
    static func innerText(_ kids: [AXNode], depth: Int) -> String {
        var next: [AXNode] = []
        for kid in kids {
            let a = kid.batch([kAXRoleAttribute, kAXSubroleAttribute, kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXChildrenAttribute])
            let role = a.string(kAXRoleAttribute)
            // A password field is an AXTextField with a secure subrole: its value never names its parent.
            if ElementNaming.isSecure(role: role, subrole: a.string(kAXSubroleAttribute)) { continue }
            if role == "AXStaticText" || role == "AXTextField" {
                let v = a.string(kAXValueAttribute).isEmpty ? a.string(kAXTitleAttribute) : a.string(kAXValueAttribute)
                if !v.trimmingCharacters(in: .whitespaces).isEmpty { return ElementNaming.capped(v) }
            }
            if role == "AXImage", !a.string(kAXDescriptionAttribute).isEmpty { return ElementNaming.capped(a.string(kAXDescriptionAttribute)) }
            next += a.children
        }
        return depth > 1 && !next.isEmpty ? innerText(next, depth: depth - 1) : ""
    }

    /// A tab group's children with its tabs cut to the selected one and
    /// those nearest it (TabStrip), and which of them are tabs.
    static func tabsKept(_ kids: [AXNode]) -> (kids: [AXNode], tabs: Set<Int>) {
        let attrs = kids.map { $0.batch([kAXRoleAttribute, kAXValueAttribute]) }
        let tabAt = attrs.indices.filter { attrs[$0].string(kAXRoleAttribute) == "AXRadioButton" }
        let selected = tabAt.firstIndex { i in
            let v = attrs[i].values[kAXValueAttribute]
            return (v as? Bool) == true || (v as? Int) == 1
        }
        let keep = Set(TabStrip.kept(count: tabAt.count, selected: selected).map { tabAt[$0] })
        var out: [AXNode] = []
        var tabs = Set<Int>()
        for (i, kid) in kids.enumerated() where !tabAt.contains(i) || keep.contains(i) {
            if keep.contains(i) { tabs.insert(out.count) }
            out.append(kid)
        }
        return (out, tabs)
    }

    /// The element table and, with `withText`, the text the windows show
    /// (ReadText). An app read for the first time waits for its page's tree.
    static func table(pid: pid_t, mapping: Mapping, limit: Int = ElementOrdering.defaultLimit,
                      maxNodes: Int = 4000, deadline: Double = 0.8,
                      withText: Bool = false) -> (entries: [ElementEntry<AXNode>], truncated: Bool, text: ReadText?, otherWindows: [String]) {
        if ManualAccessibility.enable(pid) { ManualAccessibility.settle(pid) }
        // A window's text keeps its end when it doesn't all fit (ENG-5836): the sidebar comes first in reading order.
        var text = withText ? ReadText(keep: .end) : nil
        // A terminal app (contract v1.7): its output area is read apart, and listed as one read-only element.
        let isTerminal = TerminalText.isTerminal(bundle: NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "")
        var terminal: (node: AXNode, attrs: AXAttrs, rect: (x: Int, y: Int, w: Int, h: Int), path: String, area: Double)?
        let root = AXNode.application(pid: pid)
        // Which element has the keys: a step types or sends there, and says which field it was.
        let focusedElement = root.focused?.element
        let started = Date()
        // The window the person is in (focused, else main) and what floats on the app; the app's
        // other windows are only named (WindowScope): two Chrome windows never read as one.
        let all = root.windowsFocusedFirst
        let floating = Set(all.indices.filter { ElementNaming.layer(role: all[$0].role, subrole: all[$0].subrole) != nil })
        let scope = WindowScope.split(count: all.count, transient: floating)
        let windows = scope.walked.map { all[$0] }
        let otherWindows = WindowScope.titles(scope.named.map { all[$0].string(kAXTitleAttribute) ?? "" })
        // Transient roots: context menus off the app, dialog windows, sheets and popovers in windows.
        var transient: [(AXNode, String)] = []
        func addTransient(_ n: AXNode) {
            guard let layer = ElementNaming.layer(role: n.role, subrole: n.subrole), let f = n.frame, f.width > 1, f.height > 1,
                  !transient.contains(where: { CFEqual($0.0.element, n.element) }) else { return }
            transient.append((n, layer))
        }
        root.children.forEach(addTransient)
        for w in windows {
            addTransient(w)
            w.children.forEach(addTransient)
        }
        if let bar = root.node(kAXMenuBarAttribute) {
            for item in bar.children where (item.attr(kAXSelectedAttribute) as? Bool) == true { item.children.forEach(addTransient) }
        }
        // (node, dialog text, layer, isTransientRoot, the named containers above it, is a tab)
        var stack: [(AXNode, String, String?, Bool, [String], Bool)] = windows.reversed().map { ($0, "", nil, false, [], false) }
        stack += transient.reversed().map { ($0.0, "", $0.1, true, [], false) }
        var out: [ElementEntry<AXNode>] = []
        var seen = 0
        var cut = false
        var innerNamed = 0
        while let (n, dialog, inherited, isRoot, above, isTab) = stack.popLast() {
            // A read for its text walks further: the text is what it is for.
            // A read for its text walks further and longer: the message list comes after the sidebar (ENG-5836).
            if seen >= maxNodes * (withText ? 2 : 1) || out.count >= limit * (withText ? 6 : 3)
                || Date().timeIntervalSince(started) > deadline * (withText ? 3 : 1) {
                cut = true
                break
            }
            seen += 1
            if !isRoot, transient.contains(where: { CFEqual($0.0.element, n.element) }) { continue }
            let a = n.batch(isTerminal ? terminalWalkAttributes : walkAttributes)
            let role = a.string(kAXRoleAttribute), subrole = a.string(kAXSubroleAttribute)
            if ElementNaming.isSecure(role: role, subrole: subrole) { continue }
            // The terminal's output: the text area that shows most on the frame, read after the walk.
            // Its top is far above the screen once it has scrollback: only its visible part is weighed.
            if isTerminal, role == "AXTextArea" {
                if let f = a.frame,
                   let shown = TerminalText.shown(x: Double(f.minX), y: Double(f.minY), w: Double(f.width), h: Double(f.height), on: mapping),
                   shown.area > (terminal?.area ?? 0) {
                    terminal = (n, a, shown.rect, ElementNaming.path(above), shown.area)
                }
                continue
            }
            let layer = ElementNaming.layer(role: role, subrole: subrole) ?? inherited
            let title = a.string(kAXTitleAttribute)
            let label = a.string(kAXDescriptionAttribute)
            if roles.contains(role), let f = a.frame, f.width > 1, f.height > 1,
               mapping.toShot(Double(f.minX), Double(f.minY)) != nil,
               let r = mapping.rectToShot(x: Double(f.minX), y: Double(f.minY), w: Double(f.width), h: Double(f.height)) {
                let rawText = a.optionalString(kAXValueAttribute)
                if role == "AXStaticText", let raw = rawText { text?.add(raw, path: ElementNaming.path(above)) }
                var name = ElementNaming.name(title: title, label: label, placeholder: a.string("AXPlaceholderValue"),
                                              identifier: a.string(kAXIdentifierAttribute))
                // A row, a cell or a button is often named only by the text inside it.
                if name.isEmpty, actionable.contains(role), !AXNode.textRoles.contains(role), innerNamed < maxInnerNames {
                    innerNamed += 1
                    name = innerText(a.children, depth: 2)
                }
                let rawValue = role == "AXStaticText" && name.isEmpty ? nil : rawText
                let value = rawValue.map(ElementNaming.capped).flatMap { $0.isEmpty ? nil : $0 }
                let shownName = name.isEmpty && role == "AXStaticText" ? ElementNaming.capped(rawText ?? "") : name
                if !shownName.isEmpty || value != nil || AXNode.pressRoles.contains(role) || AXNode.textRoles.contains(role),
                   let snap = AXNode.snapshot(a, pid: pid) {
                    var item = ElementItem(role: isTab ? "tab" : ElementNaming.role(role, subrole: subrole), name: shownName,
                                           value: role == "AXStaticText" ? nil : value, enabled: snap.enabled, layer: layer,
                                           dialog: dialog.isEmpty ? nil : ElementNaming.capped(dialog),
                                           x: r.x + r.w / 2, y: r.y + r.h / 2, w: r.w, h: r.h,
                                           path: ElementNaming.path(above))
                    if let focusedElement, CFEqual(focusedElement, n.element) { item.focused = true }
                    out.append(ElementEntry(item: item, actionable: actionable.contains(role), snapshot: snap, ref: n))
                }
            }
            if !AXNode.textRoles.contains(role) {
                let isDialog = role == "AXSheet" || role == "AXDialog"
                    || ["AXDialog", "AXSystemDialog", "AXApplicationDialog", "AXApplicationAlertDialog"].contains(subrole)
                let childDialog = isDialog ? (title.isEmpty ? label : title) : dialog
                // A named container adds its name to the path of what is under it.
                let own = ElementNaming.pathRoles.contains(role) ? ElementNaming.capped(title.isEmpty ? label : title) : ""
                let below = own.isEmpty ? above : above + [own]
                if role == "AXTabGroup" {
                    let (kids, tabs) = tabsKept(a.children)
                    stack.append(contentsOf: kids.enumerated().reversed().map { ($0.element, childDialog, layer, false, below, tabs.contains($0.offset)) })
                } else {
                    stack.append(contentsOf: a.children.reversed().map { ($0, childDialog, layer, false, below, false) })
                }
            }
        }
        if let terminal, let snap = AXNode.snapshot(terminal.attrs, pid: pid) {
            let (lines, linesCut) = TerminalReader.tail(terminal.node)
            let item = ElementItem(role: TerminalText.role, name: TerminalText.name,
                                   value: TerminalText.lastLine(lines).map(ElementNaming.capped), enabled: true, layer: nil, dialog: nil,
                                   x: terminal.rect.x + terminal.rect.w / 2, y: terminal.rect.y + terminal.rect.h / 2,
                                   w: terminal.rect.w, h: terminal.rect.h, path: terminal.path)
            // Listed first among what can't be acted on: it is what a terminal is read for.
            out.insert(ElementEntry(item: item, actionable: false, snapshot: snap, ref: terminal.node), at: 0)
            if withText { text = ReadText.withTerminal(lines, cut: linesCut, then: text) }
        }
        let (numbered, over) = ElementOrdering.numbered(out, limit: limit)
        return (numbered, over || cut, text, otherWindows)
    }
}

/// A terminal's output, from the end of its buffer (contract v1.7): what is on
/// screen when the view is scrolled back, else the buffer's end. Read by
/// range, so a long scrollback is never copied whole.
enum TerminalReader {
    static func tail(_ node: AXNode) -> (lines: [String], cut: Bool) {
        guard let (text, bufferCut) = end(of: node) else { return ([], false) }
        return TerminalText.tail(text, bufferCut: bufferCut)
    }

    /// The last TerminalText.readChars characters up to the visible end, and whether more come before them.
    static func end(of node: AXNode) -> (String, Bool)? {
        let total = (node.attr(kAXNumberOfCharactersAttribute) as? Int) ?? -1
        var upTo = total
        if let visible = node.attr(kAXVisibleCharacterRangeAttribute), CFGetTypeID(visible) == AXValueGetTypeID() {
            var range = CFRange()
            if AXValueGetValue(visible as! AXValue, .cfRange, &range), range.length > 0, total < 0 || range.location + range.length <= total {
                upTo = range.location + range.length
            }
        }
        if upTo > 0 {
            let start = max(0, upTo - TerminalText.readChars)
            var range = CFRange(location: start, length: upTo - start)
            if let asked = AXValueCreate(.cfRange, &range) {
                var value: CFTypeRef?
                if AXUIElementCopyParameterizedAttributeValue(node.element, kAXStringForRangeParameterizedAttribute as CFString, asked, &value) == .success,
                   let s = value as? String {
                    return (s, start > 0)
                }
            }
        }
        // No ranges: the value, its end.
        guard let whole = node.value else { return nil }
        let cut = whole.count > TerminalText.readChars
        return (cut ? String(whole.suffix(TerminalText.readChars)) : whole, cut)
    }
}
