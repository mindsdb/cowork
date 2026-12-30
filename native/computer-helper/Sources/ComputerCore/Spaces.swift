import CoreGraphics

/// One desktop (a Mission Control Space) on one display (ENG-5822 owner retest:
/// "not capable of looking across desktops").
public struct Desktop: Sendable, Equatable {
    /// The Space's managed id (CGS id64).
    public let id: UInt64
    /// The display's place in Mission Control's list, from 0.
    public let display: Int
    /// The Space's place on its display, from 0: ctrl+arrow moves one place.
    public let position: Int
    /// "Desktop N" on its display, from 1, as ctrl+N switches to it; 0 for a full-screen app's Space.
    public let index: Int
    /// From 1 across every display, as the person hears "desktop 2".
    public let number: Int
    public let fullScreen: Bool
    /// The Space each display shows now.
    public let shown: Bool

    public init(id: UInt64, display: Int, position: Int, index: Int, number: Int, fullScreen: Bool, shown: Bool) {
        self.id = id; self.display = display; self.position = position; self.index = index
        self.number = number; self.fullScreen = fullScreen; self.shown = shown
    }
}

/// Every desktop on every display, and the one the person is on, read from
/// CGSCopyManagedDisplaySpaces and CGSGetActiveSpace (the calls yabai and
/// Hammerspoon read). Pure: the helper reads the system, this shapes it.
public struct SpaceMap: Sendable, Equatable {
    public let desktops: [Desktop]
    /// The Space with the keyboard focus (CGSGetActiveSpace); 0 when unknown.
    public let active: UInt64

    public init(desktops: [Desktop], active: UInt64) {
        self.desktops = desktops; self.active = active
    }

    /// CGSCopyManagedDisplaySpaces' answer: per display, "Current Space" and
    /// "Spaces", each Space with "id64" (or "ManagedSpaceID") and "type" (0 a
    /// desktop, 4 a full-screen app). Entries it can't read are skipped.
    public static func parse(_ displays: [[String: Any]], active: UInt64) -> SpaceMap {
        var out: [Desktop] = []
        for (d, display) in displays.enumerated() {
            let shownId = spaceId(display["Current Space"] as? [String: Any] ?? [:])
            var index = 0
            for (p, space) in (display["Spaces"] as? [[String: Any]] ?? []).enumerated() {
                guard let id = spaceId(space) else { continue }
                let full = (space["type"] as? Int ?? 0) != 0
                if !full { index += 1 }
                out.append(Desktop(id: id, display: d, position: p, index: full ? 0 : index, number: out.count + 1, fullScreen: full, shown: id == shownId))
            }
        }
        return SpaceMap(desktops: out, active: active)
    }

    private static func spaceId(_ space: [String: Any]) -> UInt64? {
        for key in ["id64", "ManagedSpaceID"] {
            if let n = space[key] as? UInt64 { return n }
            if let n = space[key] as? Int, n > 0 { return UInt64(n) }
        }
        return nil
    }

    /// The desktop the person is on: the active Space, else the first one shown.
    public var current: Desktop? { desktop(id: active) ?? desktops.first(where: \.shown) }

    public func desktop(id: UInt64) -> Desktop? { desktops.first { $0.id == id } }
    public func desktop(number: Int) -> Desktop? { desktops.first { $0.number == number } }

    /// The first desktop of `ids` (a window's Spaces), the current one if it is there.
    public func desktop(of ids: [UInt64]) -> Desktop? {
        if let here = current, ids.contains(here.id) { return here }
        return desktops.first { ids.contains($0.id) }
    }

    /// ctrl+arrow presses from `from` to `to`: negative to the left. Nil when
    /// they are on different displays (the keys move the focused display only).
    public func steps(from: UInt64, to: UInt64) -> Int? {
        guard let a = desktop(id: from), let b = desktop(id: to), a.display == b.display else { return nil }
        return b.position - a.position
    }

    /// One step from the current desktop on its display: +1 right, -1 left; nil past the end.
    public func neighbour(_ step: Int) -> Desktop? {
        guard let here = current else { return nil }
        return desktops.first { $0.display == here.display && $0.position == here.position + step }
    }

    /// "My other desktop": with two on the display, the one it isn't on; else the next, or the one before.
    public var other: Desktop? { neighbour(1) ?? neighbour(-1) }
}

/// One normal window of any app, on any Space or minimised, from
/// CGWindowListCopyWindowInfo(kCGWindowListOptionAll).
public struct AnyWindow: Sendable, Equatable {
    public let id: Int
    public let pid: Int32
    public let app: String
    public let title: String
    public let bounds: CGRect
    public let onScreen: Bool

    public init(id: Int, pid: Int32, app: String, title: String, bounds: CGRect, onScreen: Bool) {
        self.id = id; self.pid = pid; self.app = app; self.title = title; self.bounds = bounds; self.onScreen = onScreen
    }
}

extension WindowStack {
    /// Every normal window, on screen or not, front to back as listed: layer 0,
    /// visible (alpha above ~0), at least 50 pt each way, with a window number.
    public static func everyWindow(_ info: [[String: Any]]) -> [AnyWindow] {
        info.compactMap { w in
            guard (w["kCGWindowLayer"] as? Int ?? -1) == 0,
                  (w["kCGWindowAlpha"] as? Double ?? 1) > 0.01,
                  let id = w["kCGWindowNumber"] as? Int,
                  let pid = (w["kCGWindowOwnerPID"] as? Int).map({ Int32($0) }),
                  let b = w["kCGWindowBounds"] as? [String: Double],
                  (b["Width"] ?? 0) >= 50, (b["Height"] ?? 0) >= 50 else { return nil }
            return AnyWindow(
                id: id, pid: pid,
                app: w["kCGWindowOwnerName"] as? String ?? "",
                title: String((w["kCGWindowName"] as? String ?? "").prefix(200)),
                bounds: CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0),
                onScreen: w["kCGWindowIsOnscreen"] as? Bool ?? false
            )
        }
    }
}

/// Whether a Mission Control shortcut is on, from com.apple.symbolichotkeys'
/// AppleSymbolicHotKeys: 79 and 81 move a Space left and right (on unless
/// turned off), 118 to 126 switch to Desktop 1 to 9 (off unless turned on).
public enum SpaceKeys {
    public static let left = 79
    public static let right = 81
    public static func desktop(_ index: Int) -> Int? { (1...9).contains(index) ? 117 + index : nil }

    /// The key and modifier flags a shortcut is bound to: the entry's own
    /// "value" "parameters" ([char, key code, modifiers]) when it has them,
    /// else what macOS ships: ctrl+fn+arrow (the arrows carry fn), ctrl+1-9.
    public static func binding(_ id: Int, in hotkeys: [String: Any]?) -> (code: UInt16, flags: UInt64)? {
        if let entry = hotkeys?[String(id)] as? [String: Any], let value = entry["value"] as? [String: Any],
           let p = value["parameters"] as? [Int], p.count == 3, p[1] >= 0, p[1] < 128, p[2] > 0 {
            return (UInt16(p[1]), UInt64(p[2]))
        }
        let control: UInt64 = 0x40000, fn: UInt64 = 0x800000
        switch id {
        case left: return (123, control | fn)
        case right: return (124, control | fn)
        case 118...126: return ([18, 19, 20, 21, 23, 22, 26, 28, 25][id - 118], control)
        default: return nil
        }
    }

    public static func enabled(_ id: Int, in hotkeys: [String: Any]?) -> Bool {
        if let entry = hotkeys?[String(id)] as? [String: Any], let on = entry["enabled"] as? Bool { return on }
        return id == left || id == right
    }
}

/// Carrying a window to another desktop the way a person does on a Mac: the
/// window held by its title bar while the desktop changes under it (ctrl+N
/// when "Switch to Desktop N" is on, else ctrl+arrow a desktop at a time),
/// then let go. macOS has no public call that moves a window between Spaces.
public enum SpaceCarry {
    /// The Mission Control shortcuts to press while the window is held, from the
    /// current desktop to `target` (same display only): ctrl+N when it is on,
    /// else ctrl+arrow steps when those are on; nil when no shortcut gets there.
    public static func shortcuts(to target: Desktop, in map: SpaceMap, hotkeys: [String: Any]?) -> [Int]? {
        guard let here = map.current, here.display == target.display, !target.fullScreen else { return nil }
        if here.id == target.id { return [] }
        if let id = SpaceKeys.desktop(target.index), SpaceKeys.enabled(id, in: hotkeys) { return [id] }
        guard let steps = map.steps(from: here.id, to: target.id) else { return nil }
        let id = steps > 0 ? SpaceKeys.right : SpaceKeys.left
        return SpaceKeys.enabled(id, in: hotkeys) ? Array(repeating: id, count: abs(steps)) : nil
    }

    /// The desktops a held window passes through on the way to `target` by ctrl-arrow, the target last: a full-screen
    /// app's Space is passed over (a window can't go there), so each press lands on the next plain desktop.
    public static func heldPath(to target: Desktop, in map: SpaceMap) -> [Desktop] {
        guard let here = map.current, here.display == target.display, here.id != target.id else { return [] }
        let line = map.desktops.filter { $0.display == here.display && !$0.fullScreen }
        let between = target.position > here.position
            ? line.filter { $0.position > here.position && $0.position <= target.position }.sorted { $0.position < $1.position }
            : line.filter { $0.position < here.position && $0.position >= target.position }.sorted { $0.position > $1.position }
        return between
    }

    /// Where to hold a window: points along its title bar (top-left origin, the
    /// band below the top edge), clear of the traffic lights at the left, the
    /// middle first, then outwards. Each is tried until one hits the window's own
    /// bar rather than a tab, a button or a field.
    public static func grabPoints(_ frame: CGRect) -> [CGPoint] {
        guard frame.width >= 160, frame.height >= 40 else { return [] }
        let y = frame.minY + 12
        let left = frame.minX + 90, right = frame.maxX - 40
        let mid = (left + right) / 2
        var xs = [mid]
        for f in [0.25, 0.75, 0.1, 0.9] { xs.append(left + (right - left) * f) }
        return xs.map { CGPoint(x: $0.rounded(), y: y) }
    }

    /// Whether the element at a grab point is the window's own bar: the window,
    /// its title text, or a plain group. Not a tab (dragging one takes the tab
    /// out), a button, a field or anything else that acts.
    public static func holds(role: String) -> Bool {
        ["AXWindow", "AXStaticText", "AXGroup", "AXToolbar", "AXUnknown"].contains(role)
    }
}

/// How to get to a window's desktop (the owner: "going to a window requires awareness of what desktop something is
/// in, and programmatically change to that desktop and bring that window up"). Tried in order, each checked:
/// the app's activation, when macOS switches Spaces on activation ("When switching to an application, switch to a
/// Space with its open windows", AppleSpacesSwitchOnActivate); then the Mission Control keys from the current desktop:
/// ctrl+N when "Switch to Desktop N" is on (a desktop, not a full-screen app's Space), else ctrl+arrow a Space at a
/// time (a full-screen Space too). Nil keys: none of them gets there, and `reason` says why.
public struct SpaceRoute: Sendable, Equatable {
    public let activate: Bool
    public let keys: [Int]?
    public let reason: String?

    public init(activate: Bool, keys: [Int]?, reason: String?) {
        self.activate = activate; self.keys = keys; self.reason = reason
    }

    public static func plan(to target: Desktop, in map: SpaceMap, hotkeys: [String: Any]?, switchOnActivate: Bool) -> SpaceRoute {
        guard let here = map.current else { return SpaceRoute(activate: switchOnActivate, keys: nil, reason: "no_spaces") }
        if here.id == target.id { return SpaceRoute(activate: false, keys: [], reason: nil) }
        // The keys move the display with the focus only: another display's desktop comes by activation alone.
        if here.display != target.display {
            return SpaceRoute(activate: switchOnActivate, keys: nil, reason: switchOnActivate ? nil : "other_display")
        }
        if !target.fullScreen, let id = SpaceKeys.desktop(target.index), SpaceKeys.enabled(id, in: hotkeys) {
            return SpaceRoute(activate: switchOnActivate, keys: [id], reason: nil)
        }
        if let steps = map.steps(from: here.id, to: target.id), steps != 0 {
            let id = steps > 0 ? SpaceKeys.right : SpaceKeys.left
            if SpaceKeys.enabled(id, in: hotkeys) { return SpaceRoute(activate: switchOnActivate, keys: Array(repeating: id, count: abs(steps)), reason: nil) }
        }
        return SpaceRoute(activate: switchOnActivate, keys: nil, reason: "desktop_keys_off")
    }

    /// Whether macOS switches Spaces when an app is activated: the global "AppleSpacesSwitchOnActivate", on unless
    /// turned off.
    public static func switchesOnActivate(_ global: [String: Any]?) -> Bool {
        if let on = global?["AppleSpacesSwitchOnActivate"] as? Bool { return on }
        if let n = global?["AppleSpacesSwitchOnActivate"] as? Int { return n != 0 }
        return true
    }
}

/// What a go-to checks before it says an app is up: the person is on the window's Space, the app is the front one,
/// and its focused window is that window. The first that doesn't hold, or nil.
public enum GoToCheck {
    /// Seconds one try of the check waits for the window to come up; two tries keep the check near 1.5 s.
    public static let tryBudget: Double = 0.6

    public static func failed(onSpace: Bool, frontIsApp: Bool, focusedIsWindow: Bool?) -> String? {
        if !onSpace { return "not_on_its_desktop" }
        if !frontIsApp { return "app_not_in_front" }
        if focusedIsWindow == false { return "window_not_focused" }
        return nil
    }
}

/// Whether the app's focused window is the one a go-to raised. By its window number when Accessibility gives one;
/// else by its title, then its frame (a browser's other window of the same process: the app is already in front, so
/// only the window itself tells a raise that failed). Nil when nothing tells (no number, no title, no frame).
public enum WindowIdentity {
    public static func same(focusedNumber: Int?, targetNumber: Int, focusedTitle: String?, targetTitle: String,
                            focusedFrame: CGRect?, targetFrame: CGRect?) -> Bool? {
        if let n = focusedNumber { return n == targetNumber }
        // One title may carry the app's name after it ("Docs - Google Chrome"): either holding the other is a match.
        if let t = focusedTitle, !t.isEmpty, !targetTitle.isEmpty { return t == targetTitle || t.hasPrefix(targetTitle) || targetTitle.hasPrefix(t) }
        if let f = focusedFrame, let b = targetFrame {
            return abs(f.minX - b.minX) < 2 && abs(f.minY - b.minY) < 2 && abs(f.width - b.width) < 2 && abs(f.height - b.height) < 2
        }
        return nil
    }
}
