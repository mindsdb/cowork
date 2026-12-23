import AppKit
import ApplicationServices
import ComputerCore

/// The person's desktops (Mission Control Spaces), across displays (ENG-5822
/// owner retest: "not capable at looking across desktops", "not capable of
/// switching between desktops"). Accessibility sees only the current Space's
/// windows; CGWindowList with kCGWindowListOptionAll sees every window, and
/// the CGS calls yabai and Hammerspoon read say which Space each is on.
/// Those calls are private: looked up at run time, read only, and when one
/// is missing the map is nil and windows carry `on_screen` alone.
enum Desktops {
    private typealias Connection = @convention(c) () -> Int32
    private typealias CopyManaged = @convention(c) (Int32) -> Unmanaged<CFArray>?
    private typealias ActiveSpace = @convention(c) (Int32) -> UInt64
    private typealias SpacesForWindows = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
    private typealias WindowOfElement = @convention(c) (AXUIElement, UnsafeMutablePointer<UInt32>) -> AXError

    private static func symbol<T>(_ name: String, as: T.Type) -> T? {
        guard let p = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }  // RTLD_DEFAULT
        return unsafeBitCast(p, to: T.self)
    }
    private static let connection = symbol("CGSMainConnectionID", as: Connection.self)
    private static let copyManaged = symbol("CGSCopyManagedDisplaySpaces", as: CopyManaged.self)
    private static let activeSpace = symbol("CGSGetActiveSpace", as: ActiveSpace.self)
    private static let spacesForWindows = symbol("CGSCopySpacesForWindows", as: SpacesForWindows.self)
    private static let windowOfElement = symbol("_AXUIElementGetWindow", as: WindowOfElement.self)

    /// Every desktop on every display, and the active one; nil without the CGS calls.
    static func map() -> SpaceMap? {
        guard let cid = connection?(), let copy = copyManaged, let active = activeSpace,
              let displays = copy(cid)?.takeRetainedValue() as? [[String: Any]] else { return nil }
        return SpaceMap.parse(displays, active: active(cid))
    }

    /// The window number of an AX window (or element in one), when the private call is there.
    static func windowNumber(_ node: AXNode) -> Int? {
        var number: UInt32 = 0
        guard windowOfElement?(node.element, &number) == .success, number > 0 else { return nil }
        return Int(number)
    }

    static func active() -> UInt64? {
        guard let cid = connection?(), let active = activeSpace else { return nil }
        return active(cid)
    }

    /// The Spaces a window is on (all of them for a window shown on every desktop); [] when unknown or minimised.
    static func spaces(of window: Int) -> [UInt64] {
        guard let cid = connection?(), let copy = spacesForWindows,
              let ids = copy(cid, 0x7, [NSNumber(value: window)] as CFArray)?.takeRetainedValue() as? [NSNumber] else { return [] }
        return ids.map(\.uint64Value)
    }

    /// Every normal window of a regular app, on any desktop, front to back, at most `most`.
    static func everyWindow(most: Int = 80) -> [AnyWindow] {
        let info = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return WindowStack.everyWindow(info)
            .filter { NSRunningApplication(processIdentifier: $0.pid)?.activationPolicy == .regular }
            .prefix(most).map { $0 }
    }

    /// `windows`' `desktops` and `everywhere` (contract v1.8): the desktops,
    /// and every window with its desktop's number (null when minimised or unknown).
    static func describe(owners: Set<pid_t>) -> (desktops: [String: Any]?, everywhere: [[String: Any]]) {
        let map = map()
        let everywhere: [[String: Any]] = everyWindow().map { w in
            let desktop = map?.desktop(of: spaces(of: w.id))
            return [
                "id": w.id, "pid": w.pid, "app": w.app, "title": w.title, "own": owners.contains(w.pid),
                "on_screen": w.onScreen, "desktop": desktop.map { $0.number as Any } ?? NSNull(),
                "hidden": NSRunningApplication(processIdentifier: w.pid)?.isHidden ?? false,
                "x": Double(w.bounds.minX), "y": Double(w.bounds.minY), "width": Double(w.bounds.width), "height": Double(w.bounds.height),
            ]
        }
        guard let map, !map.desktops.isEmpty else { return (nil, everywhere) }
        let desktops: [String: Any] = [
            "current": map.current?.number ?? NSNull(),
            // How a go-to can get to another desktop: activation that switches Spaces, and which keys are on.
            "switch_on_activate": switchesOnActivate(),
            "keys": ["arrows": SpaceKeys.enabled(SpaceKeys.right, in: hotkeys()) && SpaceKeys.enabled(SpaceKeys.left, in: hotkeys()),
                     "desktop_n": (1...9).filter { SpaceKeys.enabled(SpaceKeys.desktop($0)!, in: hotkeys()) }] as [String: Any],
            "list": map.desktops.map { d in
                ["id": d.id, "number": d.number, "display": d.display, "index": d.index, "full_screen": d.fullScreen, "shown": d.shown] as [String: Any]
            },
        ]
        return (desktops, everywhere)
    }

    // MARK: Moving

    /// How long a Space change may take to show in CGSGetActiveSpace, per try.
    static let switchTimeout: TimeInterval = 1.5
    static let poll: useconds_t = 30_000

    /// Waits until the active Space is one of `ids`; true once it is.
    private static func waitActive(_ ids: [UInt64], timeout: TimeInterval = switchTimeout) -> Bool {
        let until = Date().addingTimeInterval(timeout)
        repeat {
            if let now = active(), ids.contains(now) { return true }
            usleep(poll)
        } while Date() < until
        return active().map { ids.contains($0) } ?? false
    }

    private static func hotkeys() -> [String: Any]? {
        UserDefaults(suiteName: "com.apple.symbolichotkeys")?.dictionary(forKey: "AppleSymbolicHotKeys")
    }

    /// A Mission Control shortcut as it is bound (SpaceKeys.binding), tagged
    /// as ours. The Dock matches it against the modifier keys held, not just
    /// the key's flags: each modifier goes down first and up after.
    private static func press(_ id: Int, keys: [String: Any]?, poster: EventPoster) {
        guard let (code, flags) = SpaceKeys.binding(id, in: keys) else { return }
        let modifiers: [(CGEventFlags, CGKeyCode)] = [(.maskControl, 59), (.maskAlternate, 58), (.maskShift, 56), (.maskCommand, 55)]
            .filter { flags & $0.0.rawValue != 0 }
        func post(_ key: CGKeyCode, _ down: Bool, _ f: UInt64) {
            guard let ev = CGEvent(keyboardEventSource: poster.source, virtualKey: key, keyDown: down) else { return }
            ev.flags = CGEventFlags(rawValue: f)
            ev.setIntegerValueField(.eventSourceUserData, value: coworkEventTag)
            ev.post(tap: .cghidEventTap)
            usleep(12_000)
        }
        let held = modifiers.reduce(UInt64(0)) { $0 | $1.0.rawValue }
        for (_, key) in modifiers { post(key, true, held) }
        post(CGKeyCode(code), true, flags)
        post(CGKeyCode(code), false, flags)
        for (_, key) in modifiers.reversed() { post(key, false, 0) }
    }

    /// To desktop `target` with the keys: ctrl+arrow a Space at a time (on as
    /// macOS ships), then ctrl+N when that shortcut is on. Each press waits
    /// for the Space to change. The way it got there, or nil.
    static func keys(to target: Desktop, in map: SpaceMap, poster: EventPoster) -> String? {
        let keys = hotkeys()
        if let from = map.current?.id, let steps = map.steps(from: from, to: target.id), steps != 0 {
            let id = steps > 0 ? SpaceKeys.right : SpaceKeys.left
            if SpaceKeys.enabled(id, in: keys) {
                let line = map.desktops.filter { $0.display == target.display }.sorted { $0.position < $1.position }
                var at = map.current?.position ?? 0
                for _ in 0..<abs(steps) {
                    at += steps > 0 ? 1 : -1
                    guard let next = line.first(where: { $0.position == at }) else { break }
                    press(id, keys: keys, poster: poster)
                    if !waitActive([next.id]) { break }
                }
                if waitActive([target.id], timeout: 0.1) { return "keys" }
            }
        }
        if let id = SpaceKeys.desktop(target.index), SpaceKeys.enabled(id, in: keys) {
            press(id, keys: keys, poster: poster)
            if waitActive([target.id]) { return "desktop_key" }
        }
        return nil
    }

    /// `desktop` {op: "switch", space: id} (or `to`: a number): to that desktop.
    /// Numbers move when macOS rearranges Spaces by most recent use; a Space's
    /// id never does, so the way back goes by id. {ok, from, to, from_space, to_space, via, ms}.
    static func switchTo(space: UInt64?, number: Int, poster: EventPoster) -> [String: Any] {
        let started = Date()
        guard let map = map(), let here = map.current else { return ["ok": false, "error": "no_spaces"] }
        guard let target = space.flatMap({ map.desktop(id: $0) }) ?? map.desktop(number: number) else {
            return ["ok": false, "error": "no_such_desktop", "from": here.number, "from_space": here.id]
        }
        if target.id == here.id { return ["ok": true, "from": here.number, "to": target.number, "from_space": here.id, "to_space": here.id, "via": "here", "ms": 0] }
        let via = keys(to: target, in: map, poster: poster)
        let now = active().flatMap { map.desktop(id: $0) }
        return ["ok": via != nil, "from": here.number, "from_space": here.id, "to": now?.number ?? NSNull(), "to_space": now?.id ?? NSNull(),
                "via": via ?? NSNull(), "ms": Int(Date().timeIntervalSince(started) * 1000)]
    }

    /// Whether macOS switches to a Space with the app's windows when it is activated.
    static func switchesOnActivate() -> Bool {
        SpaceRoute.switchesOnActivate(UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain))
    }

    /// Presses a planned route's keys from the current desktop, each waited for; true once on `target`.
    private static func press(route keys: [Int], to target: Desktop, in map: SpaceMap, poster: EventPoster) -> Bool {
        let hot = hotkeys()
        if keys.count == 1, keys[0] != SpaceKeys.left, keys[0] != SpaceKeys.right {
            press(keys[0], keys: hot, poster: poster)
            return waitActive([target.id])
        }
        let line = map.desktops.filter { $0.display == target.display }.sorted { $0.position < $1.position }
        var at = map.current?.position ?? 0
        for id in keys {
            at += id == SpaceKeys.right ? 1 : -1
            guard let next = line.first(where: { $0.position == at }) else { return false }
            press(id, keys: hot, poster: poster)
            if !waitActive([next.id]) { return false }
        }
        return waitActive([target.id], timeout: 0.1)
    }

    /// `desktop` {op: "window", id, title}: that window in front, on whatever desktop it is, checked. In order, each
    /// checked: (a) the app activated, when macOS switches Spaces on activation; (b) the Mission Control keys to the
    /// window's desktop (SpaceRoute); (c) a minimized window restored, a hidden app shown, the window raised, made
    /// main and focused, the app activated. Up only when the person is on the window's Space, the app is in front and
    /// its focused window is that one (GoToCheck). {ok, path, verified, reason?, raised, via, from, to, ...}.
    static func goToWindow(_ id: Int, title: String, poster: EventPoster) -> [String: Any] {
        let started = Date()
        let ms = { Int(Date().timeIntervalSince(started) * 1000) }
        guard let w = everyWindow(most: 400).first(where: { $0.id == id }),
              let app = NSRunningApplication(processIdentifier: w.pid), !app.isTerminated else { return ["ok": false, "error": "no_such_window"] }
        if !harnessGuard.allows(front: w.pid) { return ["ok": false, "error": "harness_blocked"] }
        let map = map()
        let from = map?.current
        var ids = spaces(of: id)
        let target = map.flatMap { m in ids.isEmpty ? nil : m.desktop(of: ids) }
        let swoosh = switchesOnActivate()
        var path: [String] = []
        var via = "here"
        var reason: String? = nil
        if app.isHidden { app.unhide(); path.append("unhide") }
        if let map, let target, let here = from, !ids.contains(here.id) {
            let route = SpaceRoute.plan(to: target, in: map, hotkeys: hotkeys(), switchOnActivate: swoosh)
            var landed = false
            if route.activate {
                path.append("a:activate")
                via = "activate"
                app.activate(options: [])
                landed = waitActive(ids, timeout: 0.8)
            }
            if !landed, let keys = route.keys, !keys.isEmpty {
                path.append(keys.count == 1 && keys[0] != SpaceKeys.left && keys[0] != SpaceKeys.right ? "b:desktop_key" : "b:arrows")
                via = "keys"
                landed = press(route: keys, to: target, in: map.current?.id == active() ? map : (Desktops.map() ?? map), poster: poster)
            }
            if !landed { reason = route.reason ?? "desktop_did_not_change"; via = "none" }
        }
        // (c) In front on its desktop: restored when minimized, raised, made main and focused, the app activated.
        let node = axWindow(pid: w.pid, id: id, title: title.isEmpty ? w.title : title, bounds: w.bounds)
        if let node, (node.attr(kAXMinimizedAttribute) as? Bool) == true { node.set(kAXMinimizedAttribute, kCFBooleanFalse); path.append("unminimize"); usleep(250_000) }
        path.append("c:raise")
        var raised = raise(pid: w.pid, window: id, title: title.isEmpty ? w.title : title, bounds: w.bounds)
        app.activate(options: [])
        // (e) Checked: its Space is the one in view, the app is in front, its focused window is that one (by its
        // number, else its title or frame: the app's other window in front reads as the app in front too). A raise
        // the check doesn't see is tried once more before it says so.
        var check: String? = "not_checked"
        var focusedIsWindow: Bool? = nil
        for attempt in 0..<2 {
            if attempt == 1 {
                path.append("c:raise_again")
                raised = raise(pid: w.pid, window: id, title: title.isEmpty ? w.title : title, bounds: w.bounds) || raised
                app.activate(options: [])
            }
            // About 1.5 s for the whole check, both tries (the owner's 04:35 call: 5 s on a window that never came up).
            let until = Date().addingTimeInterval(GoToCheck.tryBudget)
            repeat {
                ids = spaces(of: id)
                let now = active()
                let onSpace = ids.isEmpty ? w.onScreen || raised : now.map { ids.contains($0) } ?? false
                let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == w.pid
                let focused = AXNode.application(pid: w.pid).node(kAXFocusedWindowAttribute)
                focusedIsWindow = focused.flatMap { f in
                    WindowIdentity.same(focusedNumber: windowNumber(f), targetNumber: id, focusedTitle: f.title,
                                        targetTitle: title.isEmpty ? w.title : title, focusedFrame: f.frame, targetFrame: w.bounds)
                }
                check = GoToCheck.failed(onSpace: onSpace, frontIsApp: front, focusedIsWindow: focusedIsWindow)
                if check == nil { break }
                usleep(60_000)
            } while Date() < until
            if check != "window_not_focused" { break }
        }
        let now = active()
        let to = now.flatMap { a in map?.desktop(id: a)?.number }
        var out: [String: Any] = ["ok": check == nil, "raised": raised, "via": via, "path": path, "switch_on_activate": swoosh,
                                  "from": from?.number ?? NSNull(), "from_space": from?.id ?? NSNull(),
                                  "target": target?.number ?? NSNull(), "target_space": target?.id ?? NSNull(),
                                  "to": to ?? NSNull(), "to_space": now ?? NSNull(), "focused_is_window": focusedIsWindow ?? NSNull(), "ms": ms()]
        if let r = reason ?? check { out["reason"] = r }
        return out
    }

    /// `desktop` {op: "carry", id, title, to | space}: the window moved to another desktop the way a person
    /// does it (macOS has no public call for that): held by its title bar, the desktop changed under it with the
    /// Mission Control keys (ctrl+N when "Switch to Desktop N" is on, else ctrl+arrow a desktop at a time), then
    /// let go, and checked on the desktops the window is on after. Cowork's own windows are never carried.
    /// {ok, via, from, to, on: [numbers]} or {ok: false, error}.
    static func carry(_ id: Int, title: String, space: UInt64?, number: Int, owners: Set<pid_t>, poster: EventPoster) -> [String: Any] {
        let started = Date()
        let ms = { Int(Date().timeIntervalSince(started) * 1000) }
        guard let w = everyWindow(most: 400).first(where: { $0.id == id }),
              let app = NSRunningApplication(processIdentifier: w.pid), !app.isTerminated else { return ["ok": false, "error": "no_such_window"] }
        if owners.contains(w.pid) { return ["ok": false, "error": "own_window"] }
        if !harnessGuard.allows(front: w.pid) { return ["ok": false, "error": "harness_blocked"] }
        guard let map = map(), let here = map.current else { return ["ok": false, "error": "no_spaces"] }
        guard let target = space.flatMap({ map.desktop(id: $0) }) ?? map.desktop(number: number) else { return ["ok": false, "error": "no_such_desktop"] }
        let before = spaces(of: id)
        if before.contains(target.id) && before.count == 1 { return ["ok": true, "via": "here", "from": here.number, "to": target.number, "on": [target.number], "ms": 0] }
        // Held where the person can see it: the window has to be on this desktop.
        guard before.contains(here.id) else { return ["ok": false, "error": "not_on_this_desktop", "from": here.number] }
        // A held window can't be carried through a full-screen app's Space with ctrl-arrow: Mission Control instead.
        let row = map.desktops.filter { $0.display == target.display }.sorted { $0.position < $1.position }
        let (lo, hi) = (min(here.position, target.position), max(here.position, target.position))
        if row.contains(where: { $0.fullScreen && $0.position > lo && $0.position < hi }) {
            if !harnessGuard.allows(front: w.pid) { return ["ok": false, "error": "harness_blocked"] }
            var out = DesktopMake.carryInMissionControl(windowTitle: title.isEmpty ? w.title : title, target: target.id, poster: poster)
            let after = spaces(of: id)
            let ok = (out["ok"] as? Bool ?? false) && after.contains(target.id) && !after.contains(here.id)
            // Then along with it, as a carry by the title bar goes: the person sees where it went.
            if ok { _ = switchTo(space: target.id, number: target.number, poster: poster) }
            out["ok"] = ok
            out["from"] = here.number; out["to"] = target.number; out["ms"] = ms()
            out["on"] = after.compactMap { map.desktop(id: $0)?.number }.sorted()
            if !ok && out["error"] == nil { out["error"] = "window_did_not_move" }
            return out
        }
        guard let presses = SpaceCarry.shortcuts(to: target, in: map, hotkeys: hotkeys()) else { return ["ok": false, "error": "no_shortcut", "from": here.number] }
        guard let node = axWindow(pid: w.pid, id: id, title: title.isEmpty ? w.title : title), let frame = node.frame else { return ["ok": false, "error": "no_such_window"] }
        node.perform(kAXRaiseAction)
        app.activate(options: [])
        usleep(250_000)
        // The bar itself under the pointer: the window's own, never a tab, a button or a field on it.
        let grab = SpaceCarry.grabPoints(frame).first { p in
            var hit: AXUIElement?
            guard AXUIElementCopyElementAtPosition(AXNode.systemWide.element, Float(p.x), Float(p.y), &hit) == .success, let hit else { return false }
            let el = AXNode(hit)
            return el.pid == w.pid && SpaceCarry.holds(role: el.role)
        }
        guard let at = grab else { return ["ok": false, "error": "no_title_bar", "from": here.number] }
        if !harnessGuard.allows(front: w.pid) { return ["ok": false, "error": "harness_blocked"] }
        func mouse(_ type: CGEventType, _ p: CGPoint) {
            guard let ev = CGEvent(mouseEventSource: poster.source, mouseType: type, mouseCursorPosition: p, mouseButton: .left) else { return }
            ev.setIntegerValueField(.eventSourceUserData, value: coworkEventTag)
            ev.post(tap: .cghidEventTap)
        }
        var held = at
        mouse(.mouseMoved, at)
        usleep(80_000)
        mouse(.leftMouseDown, at)
        usleep(150_000)
        // A small move first: macOS starts carrying a window only once it is dragged.
        for dx in [2.0, 4.0, 6.0] { held = CGPoint(x: at.x + dx, y: at.y); mouse(.leftMouseDragged, held); usleep(40_000) }
        let keys = hotkeys()
        var via = presses.first == SpaceKeys.left || presses.first == SpaceKeys.right ? "ctrl_arrow" : presses.isEmpty ? "here" : "ctrl_n"
        let line = map.desktops.filter { $0.display == target.display }.sorted { $0.position < $1.position }
        var position = here.position
        for p in presses {
            press(p, keys: keys, poster: poster)
            let next: Desktop? = p == SpaceKeys.left || p == SpaceKeys.right ? { position += p == SpaceKeys.right ? 1 : -1; return line.first { $0.position == position } }() : target
            if let next, !waitActive([next.id]) { via = "stuck"; break }
            mouse(.leftMouseDragged, held)
        }
        usleep(200_000)
        mouse(.leftMouseDragged, held)
        usleep(80_000)
        mouse(.leftMouseUp, held)
        usleep(350_000)
        let after = spaces(of: id)
        let on = after.compactMap { map.desktop(id: $0)?.number }.sorted()
        let ok = after.contains(target.id) && !after.contains(here.id)
        var out: [String: Any] = ["ok": ok, "via": via, "from": here.number, "to": target.number, "on": on, "ms": ms(),
                                  "at": active().flatMap { map.desktop(id: $0)?.number } ?? NSNull()]
        if !ok { out["error"] = via == "stuck" ? "desktop_did_not_change" : "window_did_not_move" }
        return out
    }

    /// AXRaise on the app's window with that number (else that title), waited
    /// for while a Space change settles and Accessibility starts to list it.
    /// The app's Accessibility window with that number (else that title), or nil.
    /// A window Accessibility can't number and that has no title (the owner's 17:18 call: an Incognito Chrome
    /// window) is the app's window with the same frame.
    static func axWindow(pid: pid_t, id: Int, title: String, bounds: CGRect? = nil) -> AXNode? {
        let windows = AXNode.application(pid: pid).windows
        return windows.first { node in
            var number: UInt32 = 0
            return windowOfElement?(node.element, &number) == .success && Int(number) == id
        } ?? windows.first { !title.isEmpty && $0.title == title }
          ?? bounds.flatMap { b in windows.first { $0.frame.map { abs($0.minX - b.minX) < 2 && abs($0.minY - b.minY) < 2 && abs($0.width - b.width) < 2 && abs($0.height - b.height) < 2 } ?? false } }
    }

    private static func raise(pid: pid_t, window id: Int, title: String, bounds: CGRect? = nil) -> Bool {
        let until = Date().addingTimeInterval(1.5)
        repeat {
            if let node = axWindow(pid: pid, id: id, title: title, bounds: bounds) {
                node.perform(kAXRaiseAction)
                node.set(kAXMainAttribute, kCFBooleanTrue)
                // Raised is not enough when the app is already in front: its other window keeps the keys (live eval:
                // a window on top while typing went to the one behind). Made the app's focused window too.
                node.set(kAXFocusedAttribute, kCFBooleanTrue)
                AXNode.application(pid: pid).set(kAXFocusedWindowAttribute, node.element)
                return true
            }
            usleep(50_000)
        } while Date() < until
        return false
    }
}
