// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import ApplicationServices
import ComputerCore

struct Failure: Error {
    let code: String
    let message: String
}

/// Runs one /act batch: strictly in order, one command at a time. The first
/// failure stops the batch and the rest read as `skipped`; a stop (Esc twice,
/// a takeover, /stop) ends it between events and releases what is held.
final class Executor {
    let poster = EventPoster()
    let ownerPids: Set<pid_t>
    private var held = HeldInput()
    /// Asked between events; non-nil stops the batch.
    var stopState: () -> StopState? = { nil }
    var tables: () -> ElementTableStore<AXNode> = { ElementTableStore() }
    /// The widget's own field or pill has keyboard focus: keys and clicks would land in Cowork.
    var widgetFocused: () -> Bool = { false }
    /// When the last tagged event went out (seconds since 1970), for the confirm pill's self-input guard.
    private let injectLock = NSLock()
    private var lastInjected: Double = 0
    var lastInjectedAt: Double {
        injectLock.lock()
        defer { injectLock.unlock() }
        return lastInjected
    }

    init(ownerPids: Set<pid_t>) { self.ownerPids = ownerPids }

    func run(_ raw: [[String: Any]], tableId: String?, forbidden: [CGRect]) -> (results: [[String: Any]], stopped: String?) {
        var results: [[String: Any]] = []
        var stopped: String?
        var failed = false
        // The table's app in front first, Space and all: a step never lands on whatever is on top.
        let decoded = raw.compactMap { try? Command.decode($0) }
        // Live-eval harness only: nothing at all on an app it didn't start.
        if harnessGuard.isOn, let tableId, let pid = tables().pid(of: tableId), !harnessGuard.allows(front: pid) {
            let results: [[String: Any]] = raw.indices.map { i in
                i == 0 ? ["i": 0, "ok": false, "error": "harness_blocked", "message": "That app isn't one the test harness started."] : ["i": i, "ok": false, "error": "skipped"]
            }
            return (results, nil)
        }
        if let tableId, let pid = tables().pid(of: tableId), FrontRule.needsFront(decoded) {
            let front = bringToFront(pid)
            if front != .front {
                let name = NSRunningApplication(processIdentifier: pid)?.localizedName ?? "the app"
                let first: [String: Any] = front == .stopped
                    ? ["i": 0, "ok": false, "error": "stopped", "message": "Stopped before this step."]
                    : ["i": 0, "ok": false, "error": "not_front", "message": "I couldn't bring \(name) to the front."]
                let results: [[String: Any]] = raw.indices.map { i in i == 0 ? first : ["i": i, "ok": false, "error": "skipped"] }
                return (results, front == .stopped ? (stopState()?.rawValue ?? StopState.stopRequest.rawValue) : nil)
            }
        }
        for (i, rawCommand) in raw.enumerated() {
            if failed {
                results.append(["i": i, "ok": false, "error": "skipped"])
                continue
            }
            if let s = stopState() {
                stopped = s.rawValue
                failed = true
                results.append(["i": i, "ok": false, "error": "stopped", "message": "Stopped before this step."])
                continue
            }
            do {
                let cmd = try Command.decode(rawCommand)
                var r = try execute(cmd, tableId: tableId, forbidden: forbidden)
                r["i"] = i
                r["ok"] = true
                r["at"] = epochNow()
                results.append(r)
            } catch let f as Failure {
                if f.code == "stopped" { stopped = stopState()?.rawValue ?? StopState.stopRequest.rawValue }
                results.append(["i": i, "ok": false, "error": f.code, "message": f.message])
                failed = true
            } catch let Command.DecodeError.bad(message) {
                results.append(["i": i, "ok": false, "error": "bad_command", "message": message])
                failed = true
            } catch {
                results.append(["i": i, "ok": false, "error": "bad_command", "message": "\(error)"])
                failed = true
            }
        }
        releaseAll()
        return (results, stopped)
    }

    /// Lets go of every held key and button.
    func releaseAll() {
        for e in held.releaseAll() { try? poster.post(e) }
    }

    // MARK: Commands

    private func execute(_ cmd: Command, tableId: String?, forbidden: [CGRect]) throws -> [String: Any] {
        switch cmd {
        case .wait(let ms):
            try sleep(ms)
            return ["via": "wait", "observed": NSNull()]
        case .open(let target):
            try open(target)
            return ["via": "open", "observed": NSNull()]
        case .elPress(let n), .elFocus(let n), .elType(let n, _), .elSet(let n, _):
            if case .elType = cmd { try requireWidgetUnfocused() }
            return try element(cmd, n: n, tableId: tableId, forbidden: forbidden)
        case .type(let text):
            try requirePosting()
            try requireWidgetUnfocused()
            if ChordRefusal.typingRefused(held: held.keys) { throw Failure(code: "refused_chord", message: "Text is not typed while cmd or ctrl is held.") }
            try requireNotSelfFront()
            try post(EventPlanner.plan(.type(text: text)))
            return ["via": "hid-events", "observed": NSNull()]
        case .press(let keys):
            try requirePosting()
            if ChordRefusal.isRefused(keys) {
                throw Failure(code: "refused_chord", message: "That key combination locks, logs out or force-quits, so it is never sent.")
            }
            if keys.contains(where: Keys.unpostable.contains) { throw Failure(code: "bad_command", message: "That key cannot be pressed.") }
            try requireWidgetUnfocused()
            try requireNotSelfFront()
            try post(EventPlanner.plan(cmd))
            return ["via": "hid-events", "observed": NSNull()]
        case .move, .click, .drag, .scroll:
            try requirePosting()
            if case .move = cmd {} else { try requireWidgetUnfocused() }
            for (x, y) in cmd.points { try requireNotSelf(CGPoint(x: x, y: y), forbidden: forbidden) }
            try post(EventPlanner.plan(cmd))
            return ["via": "hid-events", "observed": NSNull()]
        }
    }

    enum Front { case front, failed, stopped }

    /// Brings `pid`'s app to the front (unhidden, to its Space) and waits until it is, at most
    /// FrontRule.activateTimeout: activate first, then the way `open -a` does it, which
    /// macOS honours from a background helper and which switches Spaces. After any real
    /// activation its key window gets a moment to take the keyboard, so the first key isn't
    /// lost or sent to the app before. A stop while waiting ends it.
    func bringToFront(_ pid: pid_t) -> Front {
        if Apps.frontmost?.processIdentifier == pid { return .front }
        if !harnessGuard.allows(front: pid) { return .failed }
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return .failed }
        let deadline = Date().addingTimeInterval(FrontRule.activateTimeout)
        func waitFront(until: Date) -> Front? {
            while Date() < until {
                if stopState() != nil { return .stopped }
                if Apps.frontmost?.processIdentifier == pid { return .front }
                usleep(UInt32(FrontRule.pollInterval * 1_000_000))
            }
            return Apps.frontmost?.processIdentifier == pid ? .front : nil
        }
        // Only the app's front window comes up: never all of its windows. ENG-5836: a reopen made an
        // app bring back a minimised window of the person's, so it is sent only to an app with no window.
        if app.isHidden { app.unhide() }
        app.activate(options: [])
        var got = waitFront(until: min(deadline, Date().addingTimeInterval(0.4)))
        if got == nil, Apps.windowCount(pid) != 0 {
            got = waitFront(until: deadline)
        } else if got == nil, let url = app.bundleURL {
            let cfg = NSWorkspace.OpenConfiguration()
            cfg.activates = true
            NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in }
            got = waitFront(until: deadline)
        }
        guard got == .front else { return got ?? .failed }
        usleep(UInt32(FrontRule.settle * 1_000_000))
        return stopState() != nil ? .stopped : .front
    }

    /// Whether a click at `point` reaches `node`: the window there is its app's, and the
    /// element there is the node or one inside it.
    static func hitIs(_ node: AXNode, at point: CGPoint, pid: pid_t) -> Bool {
        guard Apps.pidAt(point) == pid else { return false }
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success,
              let found = hit else { return false }
        var current: AXNode? = AXNode(found)
        for _ in 0..<12 {
            guard let c = current else { return false }
            if CFEqual(c.element, node.element) { return true }
            current = c.parent
        }
        return false
    }

    private func requirePosting() throws {
        guard AXIsProcessTrusted() else {
            throw Failure(code: "permission_missing", message: "Accessibility is off for MindsHub Cowork, so it can't click or type.")
        }
    }

    private func requireWidgetUnfocused() throws {
        if widgetFocused() {
            throw Failure(code: "self_target", message: "The Cowork widget has the keyboard; nothing is typed or clicked until it lets go.")
        }
    }

    private func requireNotSelfFront() throws {
        if let front = Apps.frontmost?.processIdentifier, ownerPids.contains(front) {
            throw Failure(code: "self_target", message: "Cowork is in front; it never types into its own windows.")
        }
    }

    private func requireNotSelf(_ p: CGPoint, forbidden: [CGRect]) throws {
        if forbidden.contains(where: { $0.contains(p) }) {
            throw Failure(code: "self_target", message: "That point is on the Cowork widget.")
        }
        if let pid = Apps.pidAt(p), ownerPids.contains(pid) {
            throw Failure(code: "self_target", message: "That point is on a Cowork window.")
        }
        let onScreen = Displays.all().contains { $0.contains(Double(p.x), Double(p.y)) }
        if !onScreen { throw Failure(code: "off_screen", message: "That point is not on any display.") }
    }

    private func sleep(_ ms: Int) throws {
        var left = ms
        while left > 0 {
            if stopState() != nil { throw Failure(code: "stopped", message: "Stopped while waiting.") }
            let step = min(left, 50)
            usleep(useconds_t(step) * 1000)
            left -= step
        }
    }

    private func post(_ events: [OSEvent]) throws {
        for e in events {
            if stopState() != nil {
                releaseAll()
                throw Failure(code: "stopped", message: "Stopped by the person.")
            }
            if e.kind == .sleep {
                try sleep(e.ms)
                continue
            }
            // Live-eval harness only (COWORK_HARNESS_ALLOW_PIDS; unset in the product): no input to an app it didn't start.
            if harnessGuard.isOn, !harnessGuard.allows(front: Apps.frontmost?.processIdentifier) {
                releaseAll()
                throw Failure(code: "harness_blocked", message: "The app in front isn't one the test harness started.")
            }
            do { try poster.post(e) } catch {
                releaseAll()
                throw Failure(code: "permission_missing", message: "The event could not be posted.")
            }
            injectLock.lock()
            lastInjected = epochNow()
            injectLock.unlock()
            held.note(e)
        }
    }

    // MARK: Element commands

    private func element(_ cmd: Command, n: Int, tableId: String?, forbidden: [CGRect]) throws -> [String: Any] {
        let store = tables()
        guard let tableId, let entry = store.lookup(table: tableId, n: n) else {
            throw Failure(code: "element_missing", message: "No element #\(n) in that table; observe again.")
        }
        if ownerPids.contains(entry.snapshot.pid) {
            throw Failure(code: "self_target", message: "That element is in Cowork.")
        }
        // A terminal's output is read, never pressed or typed into (contract v1.7).
        if entry.item.role == TerminalText.role { throw Failure(code: "element_disabled", message: TerminalText.readOnly) }
        guard AXIsProcessTrusted() else { throw Failure(code: "permission_missing", message: "Accessibility is off.") }
        let node = entry.ref
        let now = node.snapshot()
        if let why = ElementCheck.changed(entry.snapshot, now) { throw Failure(code: "stale_target", message: why) }
        guard let now, let c = now.center else { throw Failure(code: "stale_target", message: "The element is gone.") }
        let center = CGPoint(x: c.x, y: c.y)
        func clickCenter() throws {
            try requirePosting()
            try requireNotSelf(center, forbidden: forbidden)
            try post(EventPlanner.plan(.click(x: c.x, y: c.y, button: .left, count: 1)))
        }
        func focus() -> Bool { node.set(kAXFocusedAttribute, kCFBooleanTrue) }

        switch cmd {
        case .elPress:
            guard now.enabled else { throw Failure(code: "element_disabled", message: "That element is disabled.") }
            if node.isText, focus() { return ["via": "ax-focus", "observed": NSNull()] }
            // A web view's list row (Slack's channel) takes AXPress and does nothing: a real click opens
            // it, only where the hit test finds the row itself (never a header over it, nor another app).
            if PressRoute.clicks(role: node.role, subrole: node.subrole) {
                var scrolled = false
                while true {
                    guard let at = node.snapshot()?.center else { throw Failure(code: "stale_target", message: "The element is gone.") }
                    let point = CGPoint(x: at.x, y: at.y)
                    switch PressRoute.next(pointIsElement: Self.hitIs(node, at: point, pid: now.pid), scrolled: scrolled,
                                           canAXPress: node.actions.contains(kAXPressAction)) {
                    case .click:
                        try requirePosting()
                        try requireNotSelf(point, forbidden: forbidden)
                        try post(EventPlanner.plan(.click(x: point.x, y: point.y, button: .left, count: 1)))
                        // `scrolled`: it was scrolled into view first (the log tells how each press landed).
                        return ["via": "hid-events", "scrolled": scrolled, "observed": NSNull()]
                    case .scrollAndRetry:
                        scrolled = true
                        node.perform("AXScrollToVisible")
                        usleep(150_000)
                    case .axPress:
                        if node.perform(kAXPressAction) { return ["via": "ax-press", "scrolled": scrolled, "observed": NSNull()] }
                        throw Failure(code: "off_screen", message: "That row isn't where it can be clicked.")
                    case .fail:
                        throw Failure(code: "off_screen", message: "That row isn't where it can be clicked.")
                    }
                }
            }
            if node.actions.contains(kAXPressAction), node.perform(kAXPressAction) { return ["via": "ax-press", "observed": NSNull()] }
            try clickCenter()
            return ["via": "hid-events", "observed": NSNull()]
        case .elFocus:
            if focus() { return ["via": "ax-focus", "observed": NSNull()] }
            try clickCenter()
            return ["via": "hid-events", "observed": NSNull()]
        case .elSet(_, let text):
            // The background lane: the value by Accessibility, or nothing. Never the focus, the pointer or keys.
            guard now.enabled else { throw Failure(code: "element_disabled", message: "That element is disabled.") }
            let role = node.role
            let value: CFTypeRef = SetValue.number(role: role, text: text).map { NSNumber(value: $0) } ?? (text as CFString)
            guard node.isSettable(kAXValueAttribute), node.set(kAXValueAttribute, value) else {
                throw Failure(code: "not_settable", message: "That field can't be set without using the screen.")
            }
            // A set the element didn't take is not done: the caller goes another way, or says so.
            var shown = ""
            for _ in 0..<5 {
                shown = node.string(kAXValueAttribute) ?? (node.attr(kAXValueAttribute) as? NSNumber)?.stringValue ?? ""
                if SetValue.took(text, readBack: shown, role: role) { break }
                usleep(60_000)
            }
            guard SetValue.took(text, readBack: shown, role: role) || !SetValue.numericRoles.contains(role) else {
                throw Failure(code: "not_settable", message: "That control didn't take the value.")
            }
            return ["via": "ax-set", "observed": ["value": ElementNaming.capped(shown)]]
        case .elType(_, let text):
            guard now.enabled else { throw Failure(code: "element_disabled", message: "That element is disabled.") }
            if !focus() { try clickCenter() }
            if let after = axInsert(text, node: node) {
                return ["via": "ax-insert", "observed": ["value": ElementNaming.capped(after)]]
            }
            // Keys go to whatever is in front: only when that is the element's app.
            let deadline = Date().addingTimeInterval(0.8)
            while Apps.frontmost?.processIdentifier != now.pid, Date() < deadline { usleep(20_000) }
            guard Apps.frontmost?.processIdentifier == now.pid else {
                throw Failure(code: "stale_target", message: "The element's app is not in front, so typing would reach another app.")
            }
            try post(EventPlanner.plan(.type(text: text)))
            return ["via": "hid-events", "observed": NSNull()]
        default:
            throw Failure(code: "bad_command", message: "Not an element command.")
        }
    }

    /// Inserts at the selection, else sets the value; returns the field's value read back once it shows the text.
    private func axInsert(_ text: String, node: AXNode) -> String? {
        guard !text.isEmpty, !node.isSecure else { return nil }
        let before = node.value ?? ""
        func readBack(countMustGrow: Bool) -> String? {
            for _ in 0..<30 {
                if let after = node.value, after != before, after.contains(text) {
                    if !countMustGrow || after.components(separatedBy: text).count > before.components(separatedBy: text).count { return after }
                }
                usleep(10_000)
            }
            return nil
        }
        if let whole = TypeReplace.wholeRange(of: before), node.isSettable(kAXSelectedTextRangeAttribute) {
            var range = CFRange(location: whole.location, length: whole.length)
            if let asked = AXValueCreate(.cfRange, &range) { node.set(kAXSelectedTextRangeAttribute, asked) }
        }
        if node.isSettable(kAXSelectedTextAttribute), node.set(kAXSelectedTextAttribute, text as CFString),
           let after = readBack(countMustGrow: false) { return after }
        let base = before == "\n" ? "" : before
        if node.isSettable(kAXValueAttribute), node.set(kAXValueAttribute, (base + text) as CFString),
           let after = readBack(countMustGrow: true) { return after }
        return nil
    }

    // MARK: open

    private func open(_ target: String) throws {
        let t = target.trimmingCharacters(in: .whitespaces)
        // Live-eval harness only: it opens nothing but the apps it started (a copy of the person's would come up).
        if harnessGuard.isOn, !harnessGuard.allows(front: Apps.find(t)?.processIdentifier) {
            throw Failure(code: "harness_blocked", message: "\(t) isn't an app the test harness started.")
        }
        let ws = NSWorkspace.shared
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        let done = DispatchSemaphore(value: 0)
        var failed = false
        let lower = t.lowercased()
        if lower.contains(":") {
            guard lower.hasPrefix("https://") || lower.hasPrefix("mailto:"), let url = URL(string: t) else {
                throw Failure(code: "bad_command", message: "Only https:// and mailto: links open.")
            }
            ws.open(url, configuration: cfg) { _, e in failed = e != nil; done.signal() }
        } else if let app = Self.appURL(t) {
            ws.openApplication(at: app, configuration: cfg) { _, e in failed = e != nil; done.signal() }
        } else if let folder = Self.folderURL(t), let finder = ws.urlForApplication(withBundleIdentifier: "com.apple.finder") {
            ws.open([folder], withApplicationAt: finder, configuration: cfg) { _, e in failed = e != nil; done.signal() }
        } else {
            throw Failure(code: "open_not_found", message: "Nothing called \(t) was found on this Mac.")
        }
        if done.wait(timeout: .now() + 5) == .timedOut { throw Failure(code: "timeout", message: "Opening took too long.") }
        if failed { throw Failure(code: "open_not_found", message: "\(t) could not be opened.") }
    }

    static func appURL(_ name: String) -> URL? {
        if let running = Apps.find(name)?.bundleURL { return running }
        if name.contains("."), let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) { return url }
        let file = name.lowercased().hasSuffix(".app") ? name : "\(name).app"
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        for dir in ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", "\(home)/Applications"] {
            guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir) else { continue }
            if let hit = names.first(where: { $0.lowercased() == file.lowercased() }) { return URL(fileURLWithPath: "\(dir)/\(hit)") }
        }
        return nil
    }

    static func folderURL(_ name: String) -> URL? {
        guard !name.contains("/") || name.hasPrefix("~/") else { return nil }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let relative = name.hasPrefix("~/") ? String(name.dropFirst(2)) : name
        guard !relative.contains("..") else { return nil }
        var dir: ObjCBool = false
        for base in [home, home.appendingPathComponent("Desktop"), home.appendingPathComponent("Documents")] {
            guard let names = try? FileManager.default.contentsOfDirectory(atPath: base.path) else { continue }
            if let hit = names.first(where: { $0.lowercased() == relative.lowercased() }) {
                let url = base.appendingPathComponent(hit)
                if FileManager.default.fileExists(atPath: url.path, isDirectory: &dir), dir.boolValue { return url }
            }
        }
        return nil
    }
}

/// Live-eval harness only (COWORK_HARNESS_ALLOW_PIDS; unset in every install, so it allows everything):
/// no input, activation, opening or window change on an app the harness didn't start.
let harnessGuard = HarnessGuard.from(ProcessInfo.processInfo.environment[HarnessGuard.envKey])
