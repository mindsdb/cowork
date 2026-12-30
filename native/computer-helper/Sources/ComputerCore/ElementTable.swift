// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// One row of the element table as the contract sends it. Coordinates are
/// frame pixels: x and y are the element's centre.
public struct ElementItem: Equatable, Sendable {
    public var n: Int = 0
    public var role: String
    public var name: String
    public var value: String?
    public var enabled: Bool
    public var layer: String?
    public var dialog: String?
    public var x: Int
    public var y: Int
    public var w: Int
    public var h: Int
    /// Where it sits: the names of the containers above it, outermost first,
    /// the last three joined by " > " (contract v1.1). "" when none is named.
    public var path: String
    /// The element that has the keyboard focus (the app's focused element): sent only when true, as main reads it.
    public var focused: Bool = false

    public init(role: String, name: String, value: String?, enabled: Bool, layer: String?, dialog: String?,
                x: Int, y: Int, w: Int, h: Int, path: String = "") {
        self.role = role
        self.name = name
        self.value = value
        self.enabled = enabled
        self.layer = layer
        self.dialog = dialog
        self.x = x
        self.y = y
        self.w = w
        self.h = h
        self.path = path
    }

    public var json: [String: Any] {
        var out: [String: Any] = [
            "n": n, "role": role, "name": name, "value": value as Any? ?? NSNull(), "enabled": enabled,
            "layer": layer as Any? ?? NSNull(), "dialog": dialog as Any? ?? NSNull(),
            "x": x, "y": y, "w": w, "h": h, "secure": false, "path": path,
        ]
        if focused { out["focused"] = true }
        return out
    }
}

/// What the helper remembers about a listed element and reads again right
/// before acting on it.
public struct ElementSnapshot: Equatable, Sendable {
    public var role: String
    /// Title, description, placeholder and identifier: what it is called. Its
    /// value is not part of it, so typing into a field does not make it stale.
    public var name: String
    /// Frame in global points: x, y, w, h.
    public var frame: [Double]
    public var enabled: Bool
    public var pid: Int32

    public init(role: String, name: String, frame: [Double], enabled: Bool, pid: Int32) {
        self.role = role
        self.name = name
        self.frame = frame
        self.enabled = enabled
        self.pid = pid
    }

    public var center: (x: Double, y: Double)? {
        guard frame.count == 4 else { return nil }
        return (frame[0] + frame[2] / 2, frame[1] + frame[3] / 2)
    }
}

public enum ElementCheck {
    /// Frames may differ this much (points) from rounding alone.
    public static let tolerance = 1.0

    /// nil when `now` is still the element the table listed; otherwise why
    /// not. The helper reports any of these as `stale_target`.
    public static func changed(_ then: ElementSnapshot, _ now: ElementSnapshot?) -> String? {
        guard let now else { return "The element is gone." }
        if now.pid != then.pid { return "The element is in another app now." }
        if now.role != then.role { return "The element's role changed." }
        if now.name != then.name { return "The element's label changed." }
        guard now.frame.count == 4, then.frame.count == 4 else { return "The element's frame is unknown." }
        for i in 0..<4 where abs(now.frame[i] - then.frame[i]) > tolerance { return "The element moved since the screenshot." }
        return nil
    }
}

/// One listed element: the row, plus the helper's handle and snapshot.
public struct ElementEntry<Ref> {
    public var item: ElementItem
    public var actionable: Bool
    public var snapshot: ElementSnapshot
    public var ref: Ref

    public init(item: ElementItem, actionable: Bool, snapshot: ElementSnapshot, ref: Ref) {
        self.item = item
        self.actionable = actionable
        self.snapshot = snapshot
        self.ref = ref
    }
}

public enum ElementNaming {
    public static let textLimit = 60

    /// "AXButton" -> "button", "AXSearchField" -> "searchfield".
    /// A window's own title-bar buttons (close, minimize, zoom, full screen): `window_button` in the
    /// table, so a plan moves windows with the window.* kinds, never by pressing these (ENG-5836).
    public static let windowButtons: Set<String> = ["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"]

    public static func role(_ axRole: String, subrole: String = "") -> String {
        if axRole == "AXButton", windowButtons.contains(subrole) { return "window_button" }
        // A switch (System Settings' toggles, a web page's role=switch) is a checkbox with this subrole: said as one.
        if axRole == "AXCheckBox", subrole == "AXSwitch" { return "switch" }
        let r = axRole == "AXTextField" && subrole == "AXSearchField" ? "AXSearchField" : axRole
        return (r.hasPrefix("AX") ? String(r.dropFirst(2)) : r).lowercased()
    }

    /// Whitespace collapsed, capped at 60 characters.
    public static func capped(_ s: String) -> String { capped(s, limit: textLimit) }

    /// Whitespace collapsed, capped at `limit` characters (a read of what a list says asks for more than 60).
    public static func capped(_ s: String, limit: Int) -> String {
        String(s.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(limit))
    }

    /// The first non-empty of title, description, placeholder, identifier.
    /// AppKit's generated identifiers ("_NS:179") name nothing and are skipped.
    public static func name(title: String, label: String, placeholder: String, identifier: String) -> String {
        let id = identifier.hasPrefix("_NS:") ? "" : identifier
        return capped([title, label, placeholder, id].first { !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? "")
    }

    /// A password field: never listed, and nothing under it either.
    public static func isSecure(role: String, subrole: String) -> Bool {
        role == "AXSecureTextField" || subrole == "AXSecureTextField"
    }

    /// Containers whose names say where an element sits (contract v1.1 `path`).
    public static let pathRoles: Set<String> = [
        "AXWindow", "AXSheet", "AXDialog", "AXGroup", "AXTabGroup", "AXToolbar", "AXSplitGroup", "AXScrollArea",
        "AXOutline", "AXList", "AXTable", "AXBrowser", "AXWebArea",
    ]

    /// `names` (outermost first) as an item's path: the last three, joined.
    public static func path(_ names: [String]) -> String {
        names.suffix(3).joined(separator: " > ")
    }

    /// Containers that open on top for a moment: what sits in them is listed first.
    public static func layer(role: String, subrole: String) -> String? {
        switch role {
        case "AXMenu": return "menu"
        case "AXPopover": return "popover"
        case "AXSheet": return "sheet"
        case "AXDialog": return "dialog"
        default:
            return ["AXDialog", "AXSystemDialog", "AXApplicationDialog", "AXApplicationAlertDialog"].contains(subrole) ? "dialog" : nil
        }
    }
}

/// Which of an app's windows a read walks (contract v1.7, `other_windows`):
/// the window the person is in (the first that doesn't float, focused first)
/// and the ones that float on the app (a dialog, a sheet: `transient`), all of
/// them. The app's other windows
/// are only named, so two windows of one app (two Chrome windows, each with a
/// form) never read as one.
public enum WindowScope {
    /// At most this many other windows are named.
    public static let maxNamed = 10

    public static func split(count: Int, transient: Set<Int>) -> (walked: [Int], named: [Int]) {
        let main = (0..<count).first { !transient.contains($0) }
        let walked = (0..<count).filter { $0 == main || transient.contains($0) }
        let named = (0..<count).filter { $0 != main && !transient.contains($0) }
        return (walked, Array(named.prefix(maxNamed)))
    }

    /// The other windows' titles, as the read lists them: capped, untitled ones left out.
    public static func titles(_ raw: [String]) -> [String] {
        raw.map(ElementNaming.capped).filter { !$0.isEmpty }
    }
}

public enum ElementOrdering {
    public static let defaultLimit = 150

    /// Open menus, sheets and dialogs first; then enabled actionable
    /// elements, then disabled ones, then the rest; each group in reading
    /// order. Capped at `limit` and numbered from 1. Returns the entries and
    /// whether any were cut.
    public static func numbered<Ref>(_ items: [ElementEntry<Ref>], limit: Int = defaultLimit) -> ([ElementEntry<Ref>], Bool) {
        func group(_ e: ElementEntry<Ref>) -> Int {
            (e.item.layer == nil ? 3 : 0) + (e.actionable ? (e.item.enabled ? 0 : 1) : 2)
        }
        let sorted = items.enumerated().sorted { a, b in
            let ka = (group(a.element), a.element.item.y / 8, a.element.item.x, a.offset)
            let kb = (group(b.element), b.element.item.y / 8, b.element.item.x, b.offset)
            return ka < kb
        }.map(\.element)
        var out = Array(sorted.prefix(max(0, limit)))
        for i in out.indices { out[i].item.n = i + 1 }
        return (out, items.count > out.count)
    }
}

/// The helper's last few tables, so a command written against a table anton
/// saw a moment ago still resolves (and is then re-checked).
public struct ElementTableStore<Ref> {
    public var capacity: Int
    public private(set) var order: [String] = []
    var tables: [String: (pid: Int32, byN: [Int: ElementEntry<Ref>])] = [:]

    public init(capacity: Int = 8) { self.capacity = capacity }

    public mutating func add(id: String, pid: Int32, entries: [ElementEntry<Ref>]) {
        var byN: [Int: ElementEntry<Ref>] = [:]
        for e in entries { byN[e.item.n] = e }
        order.removeAll { $0 == id }
        tables[id] = (pid, byN)
        order.append(id)
        while order.count > capacity { tables[order.removeFirst()] = nil }
    }

    public func has(_ table: String) -> Bool { tables[table] != nil }
    public func pid(of table: String) -> Int32? { tables[table]?.pid }
    public func lookup(table: String, n: Int) -> ElementEntry<Ref>? { tables[table]?.byN[n] }
}

/// The last `capacity` values by key, oldest dropped first.
public struct Ring<Value> {
    public var capacity: Int
    public private(set) var items: [(key: Int, value: Value)] = []

    public init(capacity: Int = 8) { self.capacity = capacity }

    public mutating func add(_ key: Int, _ value: Value) {
        items.removeAll { $0.key == key }
        items.append((key, value))
        if items.count > capacity { items.removeFirst(items.count - capacity) }
    }

    public func get(_ key: Int) -> Value? { items.last { $0.key == key }?.value }
    public var newest: (key: Int, value: Value)? { items.last }
}
