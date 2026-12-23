import AppKit
import ApplicationServices
import ComputerCore

/// Contract v1.12 (ENG-5836, the owner's ask): a desktop Cowork makes for a task, and that same one
/// taken away. macOS has no public call for either, so this does what a person does: Mission Control,
/// the Dock's "add desktop" button in the Spaces bar, then Mission Control closed. The new Space's id
/// comes from the CGS map before and after. Removing uses the Spaces bar's own AXRemoveDesktop action
/// on that Space's button, and only for an id main says Cowork made (main keeps that registry): the
/// helper refuses the Space that's shown, a full-screen app's, and the last desktop.
enum DesktopMake {
    private static let dockBundle = "com.apple.dock"

    private static func dock() -> AXNode? {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: dockBundle).first else { return nil }
        return AXNode.application(pid: app.processIdentifier)
    }

    /// The Dock's Spaces bar while Mission Control shows, found breadth first (a few levels deep).
    private static func spacesBar(_ dock: AXNode) -> AXNode? {
        var level = dock.children
        for _ in 0..<5 {
            if let bar = level.first(where: { $0.identifier == "mc.spaces" || $0.label == "Spaces Bar" || $0.title == "Spaces Bar" }) { return bar }
            level = level.flatMap(\.children)
        }
        return nil
    }

    private static func descendants(_ node: AXNode, depth: Int = 4) -> [AXNode] {
        guard depth > 0 else { return [] }
        return node.children.flatMap { [$0] + descendants($0, depth: depth - 1) }
    }

    /// Mission Control shown, or closed: opening its app toggles it, as its key does.
    private static func toggleMissionControl() {
        NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: "/System/Applications/Mission Control.app"), configuration: NSWorkspace.OpenConfiguration())
    }

    /// Mission Control up and its Spaces bar found (waits up to ~2 s), else nil and Mission Control closed.
    private static func openBar() -> AXNode? {
        guard let dock = dock() else { return nil }
        toggleMissionControl()
        let until = Date().addingTimeInterval(2.0)
        repeat {
            if let bar = spacesBar(dock) { return bar }
            usleep(100_000)
        } while Date() < until
        toggleMissionControl()
        return nil
    }

    private static func closeBar(_ dock: AXNode?) {
        guard let dock else { return }
        if spacesBar(dock) != nil { toggleMissionControl() }
        let until = Date().addingTimeInterval(1.5)
        while spacesBar(dock) != nil && Date() < until { usleep(100_000) }
    }

    /// {op: "create"}: a new desktop on the main display. {ok, space, number, via, ms} or {ok:false, error}.
    static func create() -> [String: Any] {
        let started = Date()
        guard let before = Desktops.map() else { return ["ok": false, "error": "not_supported"] }
        guard let bar = openBar() else { return ["ok": false, "error": "no_mission_control"] }
        let add = descendants(bar).first { $0.role == kAXButtonRole as String && ($0.label == "add desktop" || $0.identifier == "mc.spaces.add") }
        let pressed = add?.perform(kAXPressAction as String) ?? false
        var made: Desktop?
        let until = Date().addingTimeInterval(2.0)
        while pressed && made == nil && Date() < until {
            usleep(150_000)
            if let after = Desktops.map() { made = after.desktops.first { d in !d.fullScreen && before.desktop(id: d.id) == nil } }
        }
        closeBar(dock())
        guard let made else { return ["ok": false, "error": add == nil ? "element_missing" : "not_created"] }
        return ["ok": true, "space": made.id, "number": made.number, "via": "mission_control", "ms": Int(Date().timeIntervalSince(started) * 1000)]
    }

    /// {op: "remove", space}: that desktop taken away (its windows go to the next desktop, as macOS does).
    static func remove(space: UInt64) -> [String: Any] {
        let started = Date()
        guard let map = Desktops.map() else { return ["ok": false, "error": "not_supported"] }
        guard let target = map.desktop(id: space) else { return ["ok": false, "error": "no_such_desktop"] }
        if target.fullScreen { return ["ok": false, "error": "full_screen"] }
        if target.id == map.active || target.shown { return ["ok": false, "error": "shown"] }
        if map.desktops.filter({ !$0.fullScreen && $0.display == target.display }).count < 2 { return ["ok": false, "error": "last_desktop"] }
        guard openBar() != nil else { return ["ok": false, "error": "no_mission_control"] }
        // The bar's Space buttons follow the display's Spaces in order (full-screen apps included). Mission Control
        // takes the remove only once its opening has settled, and the buttons read the moment the bar shows can be
        // stale (a live run's removes all came back refused): each try waits, then reads the bar and its buttons again.
        let onDisplay = map.desktops.filter { $0.display == target.display }
        let index = onDisplay.firstIndex { $0.id == target.id } ?? -1
        var removed = false
        var buttons: [AXNode] = []
        for attempt in 0..<4 where !removed && index >= 0 {
            usleep(attempt == 0 ? 600_000 : 400_000)
            guard let dock = dock(), let fresh = spacesBar(dock) else { continue }
            buttons = descendants(fresh).filter { $0.role == kAXButtonRole as String && $0.label != "add desktop" && $0.identifier != "mc.spaces.add" }
            guard buttons.count == onDisplay.count else { continue }
            let button = buttons[index]
            if button.actions.contains("AXRemoveDesktop") { removed = button.perform("AXRemoveDesktop") }
        }
        closeBar(dock())
        let until = Date().addingTimeInterval(2.0)
        var gone = false
        // Read from the Spaces themselves, not the action's answer (it can report a failure for a remove it made).
        while !gone && Date() < until { usleep(150_000); gone = Desktops.map()?.desktop(id: space) == nil }
        if !gone { return ["ok": false, "error": removed ? "not_removed" : "element_missing", "buttons": buttons.count, "spaces": onDisplay.count] }
        return ["ok": true, "space": space, "via": "mission_control", "ms": Int(Date().timeIntervalSince(started) * 1000)]
    }

    /// A window carried to another desktop inside Mission Control: its thumbnail dragged onto the desktop's button in
    /// the Spaces bar. For a path the held-window shortcut can't take: ctrl-arrow with a window held through a
    /// full-screen app's Space drops it (the per-tool live run: "it stayed where it was when I let go").
    static func carryInMissionControl(windowTitle: String, target: UInt64, poster: EventPoster) -> [String: Any] {
        guard let map = Desktops.map(), let goal = map.desktop(id: target) else { return ["ok": false, "error": "no_such_desktop"] }
        let onDisplay = map.desktops.filter { $0.display == goal.display }
        guard let index = onDisplay.firstIndex(where: { $0.id == target }) else { return ["ok": false, "error": "no_such_desktop"] }
        guard openBar() != nil, let dock = dock() else { return ["ok": false, "error": "no_mission_control"] }
        defer { closeBar(dock) }
        func mouse(_ type: CGEventType, _ p: CGPoint) {
            guard let ev = CGEvent(mouseEventSource: poster.source, mouseType: type, mouseCursorPosition: p, mouseButton: .left) else { return }
            ev.setIntegerValueField(.eventSourceUserData, value: coworkEventTag)
            ev.post(tap: .cghidEventTap)
        }
        func spaceButton() -> CGRect? {
            guard let bar = spacesBar(dock) else { return nil }
            let buttons = descendants(bar).filter { $0.role == kAXButtonRole as String && $0.label != "add desktop" && $0.identifier != "mc.spaces.add" }
            return buttons.count == onDisplay.count ? buttons[index].frame : nil
        }
        // The window's thumbnail: Mission Control's button with the window's title (this desktop's windows only).
        var thumb: CGRect?
        for _ in 0..<10 where thumb == nil {
            usleep(150_000)
            var level = dock.children
            for _ in 0..<5 where thumb == nil {
                if let windows = level.first(where: { $0.identifier == "mc.windows" }) {
                    thumb = windows.children.first { $0.role == kAXButtonRole as String && $0.title == windowTitle }?.frame
                }
                level = level.flatMap(\.children)
            }
        }
        guard let from = thumb.map({ CGPoint(x: $0.midX, y: $0.midY) }) else { return ["ok": false, "error": "no_thumbnail"] }
        guard let first = spaceButton() else { return ["ok": false, "error": "element_missing"] }
        mouse(.mouseMoved, from)
        usleep(100_000)
        mouse(.leftMouseDown, from)
        usleep(150_000)
        // Up to the bar in steps (it opens out while something is dragged near it), then onto the desktop's button.
        var at = from
        let toBar = CGPoint(x: first.midX, y: first.midY)
        for i in 1...12 {
            at = CGPoint(x: from.x + (toBar.x - from.x) * Double(i) / 12, y: from.y + (toBar.y - from.y) * Double(i) / 12)
            mouse(.leftMouseDragged, at)
            usleep(40_000)
        }
        usleep(500_000)
        if let opened = spaceButton() {
            let onto = CGPoint(x: opened.midX, y: opened.midY)
            for i in 1...6 { mouse(.leftMouseDragged, CGPoint(x: at.x + (onto.x - at.x) * Double(i) / 6, y: at.y + (onto.y - at.y) * Double(i) / 6)); usleep(40_000) }
            at = onto
        }
        usleep(300_000)
        mouse(.leftMouseUp, at)
        usleep(400_000)
        return ["ok": true, "via": "mission_control"]
    }
}
