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
        tap.onDecision = { [unowned self] d in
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
            stateLock.unlock()
            Out.respond(id, [:])
        case "stop":
            setStop(.stopRequest)
            Out.respond(id, ["stopped": true])
        case "observe":
            observeQueue.async { self.observe(id, params) }
        case "act":
            actQueue.async { self.act(id, params) }
        default:
            Out.fail(id, "bad_command", "unknown method \(method)")
        }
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
        // misses a stop. An observe that fails leaves it pending.
        func respond(_ result: [String: Any]) {
            var r = result
            stateLock.lock()
            r["stopped"] = stop.take()?.rawValue ?? NSNull()
            stateLock.unlock()
            Out.respond(id, r)
        }
        ensureTap()
        guard CGPreflightScreenCaptureAccess() else {
            Out.fail(id, "permission_missing", "Screen Recording is off for MindsHub Cowork.")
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
            if let app = target, !ownerPids.contains(app.processIdentifier) {
                let (entries, truncated) = ElementReader.table(pid: app.processIdentifier, mapping: mapping)
                let tableId = "t\(frame.seq)"
                stateLock.lock()
                tables.add(id: tableId, pid: app.processIdentifier, entries: entries)
                stateLock.unlock()
                result["elements"] = [
                    "table_id": tableId, "truncated": truncated, "app": app.localizedName ?? "",
                    "bundle": app.bundleIdentifier ?? "", "pid": app.processIdentifier,
                    "items": entries.map(\.item.json),
                ]
            }
        }
        respond(result)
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
