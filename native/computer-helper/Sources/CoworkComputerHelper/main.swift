import AppKit
import ApplicationServices
import Carbon
import ComputerCore

/// CoworkComputerHelper: Electron main's hands and eyes on the Mac.
///
/// Protocol: newline-delimited JSON. Requests `{"id", "method", "params"}`;
/// responses `{"id", "ok": true, "result"}` or `{"id", "ok": false, "error",
/// "message"}`; unsolicited events `{"event": ...}` (talk_down, talk_up,
/// stopped, escape_key). The helper exits when stdin closes.
final class Helper: @unchecked Sendable {
    static let protocolVersion = 1

    let ownerPids: Set<pid_t>
    let capturer: Capturer
    let executor: Executor
    let tap = InputTap()
    var hotkey: Hotkey?
    var shortcut = Shortcut(Shortcut.fallback)!

    private let stateLock = NSLock()
    private var stop = StopLatch()
    private var acting = false
    private var mainBusy = false
    private var mainArmed = false
    private var widgetFocused = false
    private var confirmGrace = ConfirmGrace()
    private var tables = ElementTableStore<AXNode>(capacity: 8)

    private let observeQueue = DispatchQueue(label: "cowork.observe")
    private let actQueue = DispatchQueue(label: "cowork.act")

    init(ownerPids: Set<pid_t>) {
        self.ownerPids = ownerPids
        capturer = Capturer(excludePids: Array(ownerPids) + [ProcessInfo.processInfo.processIdentifier])
        executor = Executor(ownerPids: ownerPids)
        executor.stopState = { [unowned self] in self.stopState }
        executor.widgetFocused = { [unowned self] in
            self.stateLock.lock()
            defer { self.stateLock.unlock() }
            return self.widgetFocused
        }
        executor.tables = { [unowned self] in
            self.stateLock.lock()
            defer { self.stateLock.unlock() }
            return self.tables
        }
    }

    var stopState: StopState? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return stop.pending
    }

    var busy: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return acting || mainBusy
    }

    var busyActing: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return acting
    }

    func setStop(_ s: StopState, announce: Bool = true) {
        stateLock.lock()
        let fresh = stop.set(s)
        stateLock.unlock()
        if fresh && announce { Out.event("stopped", ["reason": s.rawValue]) }
    }

    /// The tap, (re)installed if it is not running: Accessibility may have been
    /// granted in System Settings since the last try. True when it runs.
    @discardableResult
    func ensureTap() -> Bool {
        if Thread.isMainThread { return tap.install() }
        return DispatchQueue.main.sync { tap.install() }
    }

    var permissions: [String: Any] {
        ["screen": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted()]
    }

    // MARK: Start

    func start(shortcut combo: String?) {
        tap.busy = { [unowned self] in self.busy }
        tap.armed = { [unowned self] in
            self.stateLock.lock()
            defer { self.stateLock.unlock() }
            return self.mainArmed
        }
        tap.onDecision = { [unowned self] d in
            // Esc twice with nothing acting (a live call, pending voice work): main stops it all. No stop is latched,
            // so a later task never starts stopped.
            if d == .escape && !self.busy { Out.event("stopped", ["reason": StopState.escape.rawValue]); return }
            self.stateLock.lock()
            let suspended = self.confirmGrace.suspended(now: ProcessInfo.processInfo.systemUptime)
            self.stateLock.unlock()
            if let s = StopGate.latch(d, takeoverSuspended: suspended) { self.setStop(s) }
        }
        tap.onEscapeKey = { Out.event("escape_key") }
        tap.onTalk = { edge in Out.event(edge == .down ? "talk_down" : "talk_up", ["via": "tap"]) }
        _ = tap.install()
        _ = applyShortcut(combo ?? Shortcut.fallback)
    }

    /// Registers the hold-to-talk shortcut: the Carbon hotkey first, the tap as the fallback.
    func applyShortcut(_ combo: String) -> [String: Any] {
        guard let s = Shortcut(combo) else { return ["registered": false, "via": "none", "error": "bad_shortcut"] }
        shortcut = s
        hotkey = nil
        tap.talk = nil
        if let hk = Hotkey(s, down: { Out.event("talk_down", ["via": "hotkey"]) }, up: { Out.event("talk_up", ["via": "hotkey"]) }) {
            hotkey = hk
            return ["registered": true, "via": "hotkey"]
        }
        if tap.install() {
            tap.talk = TalkTracker(shortcut: s)
            return ["registered": true, "via": "tap"]
        }
        return ["registered": false, "via": "none"]
    }

    // MARK: Requests

    func handle(_ line: String) {
        guard let data = line.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = msg["id"], let method = msg["method"] as? String else {
            Out.log("ignored a line that is not a request")
            return
        }
        let params = msg["params"] as? [String: Any] ?? [:]
        switch method {
        case "hello", "status":
            ensureTap()
            Out.respond(id, status())
        case "set_confirm_pending":
            // While the confirm pill waits, and just after, reaching for it is its
            // answer, not a takeover. A stop latched before it opened stays.
            stateLock.lock()
            confirmGrace.set(open: params["pending"] as? Bool ?? false, now: ProcessInfo.processInfo.systemUptime)
            stateLock.unlock()
            Out.respond(id, [:])
        case "set_widget_focus":
            stateLock.lock()
            widgetFocused = params["focused"] as? Bool ?? false
            stateLock.unlock()
            Out.respond(id, [:])
        case "last_injection":
            Out.respond(id, ["at": executor.lastInjectedAt, "acting": busyActing])
        case "request_permission":
            let kind = params["kind"] as? String ?? ""
            DispatchQueue.main.async {
                switch kind {
                case "screen": _ = CGRequestScreenCaptureAccess()
                case "accessibility":
                    let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                    _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
                    _ = self.tap.install()
                default: break
                }
                Out.respond(id, ["permissions": self.permissions])
            }
        case "set_shortcut":
            let combo = params["shortcut"] as? String ?? ""
            DispatchQueue.main.async { Out.respond(id, self.applyShortcut(combo)) }
        case "set_busy":
            stateLock.lock()
            mainBusy = params["busy"] as? Bool ?? false
            mainArmed = params["armed"] as? Bool ?? false
            stateLock.unlock()
            Out.respond(id, [:])
        case "stop":
            setStop(.stopRequest)
            Out.respond(id, ["stopped": true])
        case "windows":
            // Contract v1.4: what the person can see, for describing the
            // screen (never for acting): the frontmost app, Cowork included,
            // and the normal windows on screen, front to back.
            DispatchQueue.global(qos: .userInitiated).async { Out.respond(id, self.windows()) }
        case "desktop":
            // Contract v1.8: to another desktop ({op: "switch", to}) or to one
            // window wherever it is ({op: "window", id, title}). On the act
            // queue: never in the middle of an act.
            actQueue.async {
                let poster = self.executor.poster
                switch params["op"] as? String {
                case "switch":
                    let space = (params["space"] as? Int).flatMap { $0 > 0 ? UInt64($0) : nil }
                    Out.respond(id, Desktops.switchTo(space: space, number: params["to"] as? Int ?? 0, poster: poster))
                case "window": Out.respond(id, Desktops.goToWindow(params["id"] as? Int ?? 0, title: params["title"] as? String ?? "", poster: poster))
                // A window carried to another desktop by its title bar (ENG-5836, the owner: "can you make drag work").
                case "carry":
                    let space = (params["space"] as? Int).flatMap { $0 > 0 ? UInt64($0) : nil }
                    Out.respond(id, Desktops.carry(params["id"] as? Int ?? 0, title: params["title"] as? String ?? "", space: space, number: params["to"] as? Int ?? 0, owners: self.ownerPids, poster: poster))
                // Contract v1.12: a desktop made for a task, and only such a desktop removed (main's registry).
                case "create": Out.respond(id, DesktopMake.create())
                case "remove":
                    guard let space = (params["space"] as? Int).flatMap({ $0 > 0 ? UInt64($0) : nil }) else { Out.fail(id, "bad_command", "remove needs space"); return }
                    Out.respond(id, DesktopMake.remove(space: space))
                default: Out.fail(id, "bad_command", "desktop op is switch, window, carry, create or remove")
                }
            }
        case "window":
            // Contract v1.10: a window moved, sized, tiled, minimized, restored, closed or raised. On the act queue.
            actQueue.async { Out.respond(id, WindowSteps.run(params, owners: self.ownerPids)) }
        case "menu":
            // Contract v1.10: the front app's menu item by its path, pressed. On the act queue.
            actQueue.async { Out.respond(id, WindowSteps.menu(params, owners: self.ownerPids)) }
        case "map_window":
            // Contract v1.13 (computer-map.1): one app's window as Accessibility nodes, and its menu bar, read-only.
            observeQueue.async { Out.respond(id, MapRead.run(params, owners: self.ownerPids)) }
        case "attention":
            // Contract v1.9: where the person's attention is, read-only, no capture.
            DispatchQueue.global(qos: .userInitiated).async { Out.respond(id, AttentionRead.now(owners: self.ownerPids)) }
        case "observe":
            observeQueue.async { self.observe(id, params) }
        case "act":
            actQueue.async { self.act(id, params) }
        default:
            Out.fail(id, "bad_command", "unknown method \(method)")
        }
    }

    func windows() -> [String: Any] {
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let front = Apps.frontmost
        let pointer = CGEvent(source: nil)?.location
        let shown = WindowStack.appWindows(info)
        let (desktops, everywhere) = Desktops.describe(owners: ownerPids)
        let onScreen = Set(shown.map(\.pid))
        return [
            "frontmost": front.map { ["app": $0.localizedName ?? "", "bundle": $0.bundleIdentifier ?? "", "pid": $0.processIdentifier, "own": ownerPids.contains($0.processIdentifier)] }.orNull,
            "pointer": pointer.map { ["x": Double($0.x), "y": Double($0.y)] }.orNull,
            // v1.7: every regular app that runs, wherever its windows are (another Space, full screen).
            "running": Apps.running(front: front, onScreen: shown.map(\.pid), excluding: ownerPids).map { a in
                // v1.8: whether it has a window on this desktop, and the desktops its windows are on.
                ["app": a.localizedName ?? "", "bundle": a.bundleIdentifier ?? "", "pid": a.processIdentifier, "hidden": a.isHidden,
                 "on_screen": onScreen.contains(a.processIdentifier),
                 "desktops": Array(Set(everywhere.filter { ($0["pid"] as? pid_t) == a.processIdentifier }.compactMap { $0["desktop"] as? Int })).sorted()] as [String: Any]
            },
            // v1.8: every desktop (null without them), and every window on any of them.
            "desktops": desktops ?? NSNull(),
            "everywhere": everywhere,
            "windows": shown.map { w in
                ["pid": w.pid, "app": w.app, "title": w.title, "own": ownerPids.contains(w.pid),
                 "x": Double(w.bounds.minX), "y": Double(w.bounds.minY), "width": Double(w.bounds.width), "height": Double(w.bounds.height)] as [String: Any]
            },
        ]
    }

    func status() -> [String: Any] {
        [
            "version": Self.protocolVersion,
            "permissions": permissions,
            "displays": Displays.all().map(Displays.json),
            "tap": tap.running,
            "stop_controls": tap.running,
            "talk": hotkey != nil ? "hotkey" : tap.talk != nil ? "tap" : "none",
            "busy": busy,
            "mask": capturer.mask.stats(),
        ]
    }

    private func observe(_ id: Any, _ p: [String: Any]) {
        // An observe that answers takes the pending stop: it reports it in
        // `stopped` and clears it, so anton looks before it acts again and never
        // misses a stop. An observe that fails leaves it pending. `keep_stop`
        // (v1.3, the voice loop's and the screen context's reads) reports it
        // and leaves it pending: a read between steps never clears a stop.
        let keep = p["keep_stop"] as? Bool == true
        func respond(_ result: [String: Any]) {
            var r = result
            stateLock.lock()
            r["stopped"] = (keep ? stop.pending : stop.take())?.rawValue ?? NSNull()
            stateLock.unlock()
            Out.respond(id, r)
        }
        ensureTap()
        // Contract v1.1: `frame: false` reads the element table alone, with no
        // capture (Accessibility only); `window: true` captures the target
        // app's window alone, long edge at most 768.
        if p["frame"] as? Bool == false {
            observeElementsOnly(p, respond)
            return
        }
        guard CGPreflightScreenCaptureAccess() else {
            Out.fail(id, "permission_missing", "Screen Recording is off for MindsHub Cowork.")
            return
        }
        if p["window"] as? Bool == true {
            observeWindow(id, p, respond)
            return
        }
        let displayID = (p["display"] as? NSNumber).map { CGDirectDisplayID($0.uint32Value) } ?? Displays.underPointer()
        let maxEdge = min(1920, max(320, (p["max_edge"] as? NSNumber)?.intValue ?? 1280))
        let afterSeq = (p["after_seq"] as? NSNumber)?.intValue
        let timeout = Double(min(10_000, max(0, (p["timeout_ms"] as? NSNumber)?.intValue ?? 1500))) / 1000
        let wantElements = p["elements"] as? Bool ?? true
        let started = DispatchSemaphore(value: 0)
        var startError: Error?
        Task {
            do { try await capturer.ensure(display: displayID, maxEdge: maxEdge) } catch { startError = error }
            started.signal()
        }
        started.wait()
        if let startError {
            Out.fail(id, "helper_unavailable", "Screen capture could not start: \(startError.localizedDescription)")
            return
        }
        let front = Apps.frontmost
        var result: [String: Any] = [
            "frontmost": front.map { ["app": $0.localizedName ?? "", "bundle": $0.bundleIdentifier ?? "", "pid": $0.processIdentifier] }.orNull,
            "frame": NSNull(), "elements": NSNull(), "pointer": NSNull(), "frames_held": NSNull(),
        ]
        // After a (re)start the ring is empty: this waits for a frame taken since, at least 2 s.
        let got = capturer.frame(afterSeq: afterSeq, timeout: capturer.isEmpty ? max(timeout, 2) : timeout)
        if let hold = capturer.holdState {
            result["frames_held"] = ["reason": hold.reason, "since": hold.since]
            respond(result)
            return
        }
        guard let (frame, changed) = got else {
            Out.fail(id, "timeout", "No screen frame arrived in time.")
            return
        }
        let mapping = Mapping(shotW: frame.width, shotH: frame.height, display: frame.display)
        result["frame"] = [
            "seq": frame.seq, "captured_at": frame.capturedAt, "width": frame.width, "height": frame.height,
            "display": frame.display.id, "changed": changed, "capture": frame.capture, "changed_rect": frame.changedRect.orNull,
            "jpeg_b64": frame.jpeg.base64EncodedString(),
            "geometry": ["x": frame.display.x, "y": frame.display.y, "width_pt": frame.display.widthPt,
                         "height_pt": frame.display.heightPt, "scale": frame.display.scale],
        ]
        if let pt = CGEvent(source: nil)?.location, let shot = mapping.toShot(Double(pt.x), Double(pt.y)) {
            result["pointer"] = ["x": shot.x, "y": shot.y]
        }
        if wantElements, AXIsProcessTrusted() {
            let target = (p["target_app"] as? String).flatMap { Apps.find($0) } ?? front
            if let app = target { result["elements"] = elements(of: app, mapping: mapping, seq: frame.seq) ?? NSNull() }
        }
        respond(result)
    }

    /// One app's element table against `mapping`, kept for /act as "t<seq>". Nil for our own app.
    /// An elements-only read (`frame: false`) has no frame to keep fresh: it may take longer.
    static let elementsOnlyDeadline = 2.0

    private func elements(of app: NSRunningApplication, mapping: Mapping, seq: Int, deadline: Double = 0.8, withText: Bool = false) -> [String: Any]? {
        guard !ownerPids.contains(app.processIdentifier) else { return nil }
        let (entries, truncated, text, otherWindows) = ElementReader.table(pid: app.processIdentifier, mapping: mapping, deadline: deadline, withText: withText)
        let tableId = "t\(seq)"
        stateLock.lock()
        tables.add(id: tableId, pid: app.processIdentifier, entries: entries)
        stateLock.unlock()
        var out: [String: Any] = [
            "table_id": tableId, "truncated": truncated, "app": app.localizedName ?? "",
            "bundle": app.bundleIdentifier ?? "", "pid": app.processIdentifier,
            "items": entries.map(\.item.json),
        ]
        // Contract v1.5: `text: true` adds what the windows say, for a read.
        if let text { out["text"] = text.json }
        // Contract v1.7: the app's other windows, by title only (the read is of the one in front).
        if !otherWindows.isEmpty { out["other_windows"] = otherWindows }
        return out
    }

    private static func frameJSON(seq: Int, capture: Int, width: Int, height: Int, g: DisplayGeometry, jpeg: Data?) -> [String: Any] {
        [
            "seq": seq, "captured_at": epochNow(), "width": width, "height": height, "display": g.id, "changed": true,
            "capture": capture, "changed_rect": NSNull(), "jpeg_b64": jpeg.map { $0.base64EncodedString() } ?? NSNull(),
            "geometry": ["x": g.x, "y": g.y, "width_pt": g.widthPt, "height_pt": g.heightPt, "scale": g.scale],
        ]
    }

    /// `frame: false`: the element table alone, in a frame of the display's own
    /// points (no picture, `jpeg_b64` null), so /act still maps its pixels.
    private func observeElementsOnly(_ p: [String: Any], _ respond: ([String: Any]) -> Void) {
        let front = p["skip_own"] as? Bool == true ? Apps.frontmostOther(excluding: ownerPids) : Apps.frontmost
        let target = (p["target_app"] as? String).flatMap { Apps.find($0) } ?? front
        var result: [String: Any] = [
            "frontmost": front.map { ["app": $0.localizedName ?? "", "bundle": $0.bundleIdentifier ?? "", "pid": $0.processIdentifier] }.orNull,
            "frame": NSNull(), "elements": NSNull(), "pointer": NSNull(), "frames_held": NSNull(),
        ]
        guard AXIsProcessTrusted() else {
            result["frames_held"] = ["reason": "accessibility_off", "since": epochNow()]
            respond(result)
            return
        }
        let g = WindowShot.display(for: target.flatMap { WindowShot.front(of: $0.processIdentifier)?.bounds })
        let (seq, capture) = capturer.nextVirtualSeq()
        let width = max(1, Int(g.widthPt.rounded())), height = max(1, Int(g.heightPt.rounded()))
        let mapping = Mapping(shotW: width, shotH: height, display: g)
        result["frame"] = Self.frameJSON(seq: seq, capture: capture, width: width, height: height, g: g, jpeg: nil)
        if let pt = CGEvent(source: nil)?.location, let shot = mapping.toShot(Double(pt.x), Double(pt.y)) {
            result["pointer"] = ["x": shot.x, "y": shot.y]
        }
        if p["elements"] as? Bool ?? true, let app = target {
            result["elements"] = elements(of: app, mapping: mapping, seq: seq, deadline: Self.elementsOnlyDeadline,
                                          withText: p["text"] as? Bool == true) ?? NSNull()
        }
        respond(result)
    }

    /// `window: true`: the target app's frontmost window alone, long edge at
    /// most 768 (or `max_edge`, if smaller), password fields blacked out or the
    /// frame held. Its pixels map to the window's own bounds.
    private func observeWindow(_ id: Any, _ p: [String: Any], _ respond: @escaping ([String: Any]) -> Void) {
        let front = p["skip_own"] as? Bool == true ? Apps.frontmostOther(excluding: ownerPids) : Apps.frontmost
        guard let app = (p["target_app"] as? String).flatMap({ Apps.find($0) }) ?? front,
              !ownerPids.contains(app.processIdentifier),
              let win = WindowShot.front(of: app.processIdentifier) else {
            Out.fail(id, "element_missing", "That app has no window on screen.")
            return
        }
        let edge = min(WindowShot.maxEdge, max(320, (p["max_edge"] as? NSNumber)?.intValue ?? WindowShot.maxEdge))
        let g = WindowShot.geometry(win.bounds, on: WindowShot.display(for: win.bounds))
        var result: [String: Any] = [
            "frontmost": front.map { ["app": $0.localizedName ?? "", "bundle": $0.bundleIdentifier ?? "", "pid": $0.processIdentifier] }.orNull,
            "frame": NSNull(), "elements": NSNull(), "pointer": NSNull(), "frames_held": NSNull(),
        ]
        switch capturer.mask.windowVerdict(pid: app.processIdentifier, window: g) {
        case .hold(let reason):
            result["frames_held"] = ["reason": reason, "since": epochNow()]
            respond(result)
        case .mask(let fields):
            let done = DispatchSemaphore(value: 0)
            var shot: CGImage?
            var failure: Error?
            Task {
                do { shot = try await WindowShot.image(win.id, geometry: g, edge: edge) } catch { failure = error }
                done.signal()
            }
            done.wait()
            guard let cg = shot, let jpeg = Capturer.encode(cg, fields: fields, display: g, context: CIContext(options: [.cacheIntermediates: false])) else {
                Out.fail(id, "helper_unavailable", failure.map { "The window could not be captured: \($0.localizedDescription)" } ?? "The window could not be captured.")
                return
            }
            let (seq, capture) = capturer.nextVirtualSeq()
            result["frame"] = Self.frameJSON(seq: seq, capture: capture, width: cg.width, height: cg.height, g: g, jpeg: jpeg)
            if p["elements"] as? Bool ?? true {
                result["elements"] = elements(of: app, mapping: Mapping(shotW: cg.width, shotH: cg.height, display: g), seq: seq) ?? NSNull()
            }
            respond(result)
        }
    }

    /// Waits for the act queue, then lets go of anything held. Never on the main thread.
    func drainAndRelease() {
        actQueue.sync { executor.releaseAll() }
    }

    private func act(_ id: Any, _ p: [String: Any]) {
        let commands = p["commands"] as? [[String: Any]] ?? []
        let forbidden = (p["forbidden_rects"] as? [[Double]] ?? []).compactMap { r -> CGRect? in
            r.count == 4 ? CGRect(x: r[0], y: r[1], width: r[2], height: r[3]) : nil
        }
        // Without the tap, Esc twice and taking over could not stop the agent: it does not act.
        guard ensureTap() else {
            let results: [[String: Any]] = commands.indices.map { i in
                i == 0
                    ? ["i": i, "ok": false, "error": "permission_missing",
                       "message": "Stop controls aren't ready: allow Accessibility for MindsHub Cowork so Esc twice can stop it."]
                    : ["i": i, "ok": false, "error": "skipped"]
            }
            Out.respond(id, ["results": results, "stopped": NSNull(), "last_seq": capturer.latestSeq])
            return
        }
        stateLock.lock()
        acting = true
        confirmGrace.actStarted()
        stateLock.unlock()
        let (results, stopped) = executor.run(commands, tableId: p["table_id"] as? String, forbidden: forbidden)
        // Events still in flight count as ours for a moment.
        usleep(150_000)
        stateLock.lock()
        acting = false
        stateLock.unlock()
        Out.respond(id, ["results": results, "stopped": stopped.orNull, "last_seq": capturer.latestSeq])
    }
}

// MARK: Entry

var owners = Set<pid_t>()
var shortcutArg: String?
var args = CommandLine.arguments.dropFirst().makeIterator()
while let a = args.next() {
    switch a {
    case "--owner-pid": if let v = args.next(), let pid = Int32(v) { owners.insert(pid) }
    case "--shortcut": shortcutArg = args.next()
    case "--version":
        print("CoworkComputerHelper protocol \(Helper.protocolVersion)")
        exit(0)
    case "--probe":
        // Settings' re-check before the feature runs: this binary's own permissions, the same
        // reading the running helper reports, without starting anything. One JSON line, then exit.
        let probe: [String: Any] = [
            "screen": CGPreflightScreenCaptureAccess(),
            "accessibility": AXIsProcessTrusted(),
            "stop_controls": CGPreflightListenEventAccess() || AXIsProcessTrusted(),
        ]
        if let data = try? JSONSerialization.data(withJSONObject: probe), let line = String(data: data, encoding: .utf8) { print(line) }
        exit(0)
    default: break
    }
}
if owners.isEmpty { owners.insert(getppid()) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let helper = Helper(ownerPids: owners)
KeyboardLayout.shared.refresh()
DistributedNotificationCenter.default().addObserver(
    forName: Notification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String), object: nil, queue: .main
) { _ in KeyboardLayout.shared.refresh() }
helper.start(shortcut: shortcutArg)

signal(SIGPIPE, SIG_IGN)
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        helper.handle(line)
    }
    // stdin closed: Electron main is gone or stopped us. A running batch is
    // stopped, then held keys are let go on the act queue, after it, so the
    // two never post at once.
    helper.setStop(.stopRequest, announce: false)
    helper.drainAndRelease()
    ManualAccessibility.restoreAll()
    exit(0)
}
Out.event("ready", helper.status())
app.run()
