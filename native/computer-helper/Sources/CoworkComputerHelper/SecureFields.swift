// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import ApplicationServices
import ComputerCore

/// Password fields to black out of a frame before it is encoded: their
/// bounds only, never their values. Frames go out only when the helper can
/// show that no password field on screen is left unmasked.
///
/// - The focused element fails closed: a password field without bounds, or
///   one that can't be read (an AX error other than "no value"), holds the
///   frame.
/// - Every app with a normal window on the captured display is scanned, each
///   within its own budget (nodes and time). Web pages are searched with
///   AXUIElementsForSearchPredicate where the browser supports it. An app's
///   result is kept until its windows or its focus change, or the screen
///   changes over one of its windows (ScanCache).
/// - A scan that can't finish holds the frame for the frontmost app, or for an
///   app whose focus is a password field (`mask_scan_incomplete`,
///   `ax_read_failed`); a background app's unfinished scan counts as showing
///   no password field.
/// - System UI that never hosts one (the Dock, the menu bar and its extras,
///   Control Centre, Notification Centre, Stage Manager) is not scanned. A
///   system password prompt (SecurityAgent) on screen holds the frame.
/// - Without Accessibility nothing can be proven, so frames are held.
final class SecureFieldMask: @unchecked Sendable {
    enum Verdict: Equatable {
        case mask([CGRect])
        case hold(String)  // the contract's frames_held reason
    }

    static let maxNodesPerApp = 4000
    static let deadlinePerApp = 0.3
    static let promptOwners: Set<String> = ["SecurityAgent", "coreautha", "coreauthd"]

    private struct AppWindows {
        var pid: pid_t
        var windows: [[Double]]
    }

    private struct Cached {
        var key: ScanCache.Key
        var scan: MaskScan
    }

    private let lock = NSLock()
    private var cache: [pid_t: Cached] = [:]
    private let excluded: Set<pid_t>
    // Instrumentation, for the helper's status.
    private var frames = 0
    private var held = 0
    private var lastScanMs: [String: Double] = [:]
    private var lastHold: String?

    init(excluded: Set<pid_t> = []) { self.excluded = excluded }

    func stats() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return [
            "frames": frames, "held": held, "hold_rate": frames == 0 ? 0 : Double(held) / Double(frames),
            "last_hold": lastHold as Any? ?? NSNull(), "scan_ms": lastScanMs,
        ]
    }

    /// A window-only frame (contract v1.1 `window: true`) holds that one
    /// window's pixels, nothing over it: only its app's password fields
    /// matter. Its scan must complete; a system password prompt still holds it.
    func windowVerdict(pid: pid_t, window: DisplayGeometry) -> Verdict {
        guard AXIsProcessTrusted() else { return .hold("accessibility_off") }
        let (_, prompt) = Self.visibleApps(on: window, excluding: excluded)
        if prompt { return .hold("password_field_unbounded") }
        let v: Verdict
        // One app, once per frame asked for: it may take longer than a stream frame's scans.
        switch MaskDecision.combine([Self.scan(pid: pid, deadline: 1.0)]) {
        case .hold(let why): v = .hold(why)
        case .mask(let rects): v = .mask(rects.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) })
        }
        lock.lock()
        frames += 1
        if case .hold(let why) = v {
            held += 1
            lastHold = why
        }
        lock.unlock()
        return v
    }

    func verdict(display: DisplayGeometry, changed: [Double]?) -> Verdict {
        let v = decide(display: display, changed: changed)
        lock.lock()
        frames += 1
        if case .hold(let why) = v {
            held += 1
            lastHold = why
        }
        lock.unlock()
        return v
    }

    private func decide(display: DisplayGeometry, changed: [Double]?) -> Verdict {
        guard AXIsProcessTrusted() else { return .hold("accessibility_off") }
        var out: [CGRect] = []
        let sys = AXNode.systemWide
        AXUIElementSetMessagingTimeout(sys.element, 0.15)
        let app = sys.read(kAXFocusedApplicationAttribute)
        switch app.error {
        case .success:
            guard let v = app.value, CFGetTypeID(v) == AXUIElementGetTypeID() else { return .hold("ax_read_failed") }
            let appNode = AXNode(v as! AXUIElement)
            AXUIElementSetMessagingTimeout(appNode.element, 0.15)
            let focus = appNode.read(kAXFocusedUIElementAttribute)
            switch focus.error {
            case .success:
                guard let f = focus.value, CFGetTypeID(f) == AXUIElementGetTypeID() else { return .hold("ax_read_failed") }
                let node = AXNode(f as! AXUIElement)
                let role = node.read(kAXRoleAttribute), sub = node.read(kAXSubroleAttribute)
                if role.error != .success && role.error != .noValue { return .hold("ax_read_failed") }
                let roleS = (role.value as? String) ?? "", subS = (sub.value as? String) ?? ""
                if ElementNaming.isSecure(role: roleS, subrole: subS) {
                    guard let r = node.frame, r.width > 0, r.height > 0, r.minX.isFinite, r.minY.isFinite else {
                        return .hold("password_field_unbounded")
                    }
                    out.append(r)
                }
            case .noValue, .attributeUnsupported, .cannotComplete:
                break  // the frontmost app's scan below decides
            case .apiDisabled:
                return .hold("accessibility_off")
            default:
                return .hold("ax_read_failed")
            }
        case .noValue, .attributeUnsupported, .cannotComplete:
            break
        case .apiDisabled:
            return .hold("accessibility_off")
        default:
            return .hold("ax_read_failed")
        }
        let (apps, prompt) = Self.visibleApps(on: display, excluding: excluded)
        if prompt { return .hold("password_field_unbounded") }
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        var scans: [MaskScan] = []
        var alive = Set<pid_t>()
        for a in apps {
            alive.insert(a.pid)
            let (focusHash, secureFocus) = Self.focus(of: a.pid)
            let key = ScanCache.Key(windows: a.windows, focus: focusHash)
            lock.lock()
            let cached = cache[a.pid]
            lock.unlock()
            var scan: MaskScan
            if let cached, !ScanCache.stale(cached.key, now: key, changed: changed) {
                scan = cached.scan
            } else {
                let started = Date()
                scan = Self.scan(pid: a.pid)
                let ms = Date().timeIntervalSince(started) * 1000
                lock.lock()
                cache[a.pid] = Cached(key: key, scan: scan)
                let name = NSRunningApplication(processIdentifier: a.pid)?.localizedName ?? "pid \(a.pid)"
                lastScanMs[name] = (ms * 10).rounded() / 10
                lock.unlock()
            }
            scans.append(ScanCache.settle(scan, frontmost: a.pid == front, secureFocus: secureFocus))
        }
        lock.lock()
        cache = cache.filter { alive.contains($0.key) }
        if lastScanMs.count > 24 { lastScanMs.removeAll() }
        lock.unlock()
        switch MaskDecision.combine(scans) {
        case .hold(let why): return .hold(why)
        case .mask(let rects): return .mask(out + rects.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) })
        }
    }

    /// The apps with a normal window on the display, frontmost first, with
    /// those windows; and whether a system password prompt shows there.
    private static func visibleApps(on display: DisplayGeometry, excluding: Set<pid_t>) -> ([AppWindows], Bool) {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return ([], false) }
        let area = CGRect(x: display.x, y: display.y, width: display.widthPt, height: display.heightPt)
        var apps: [AppWindows] = []
        var prompt = false
        for w in info {
            guard let pid = w[kCGWindowOwnerPID as String] as? pid_t, !excluding.contains(pid),
                  let layer = w[kCGWindowLayer as String] as? Int,
                  (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
            let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
            guard r.width >= 2, r.height >= 2, r.intersects(area) else { continue }
            let owner = w[kCGWindowOwnerName as String] as? String ?? ""
            if promptOwners.contains(owner) {
                prompt = true
                continue
            }
            // Menu-bar extras and other system layers never hold a password field.
            guard layer == 0 else { continue }
            if let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier, maskScanSkips.contains(bundle) { continue }
            let rect = [Double(r.minX), Double(r.minY), Double(r.width), Double(r.height)]
            if let i = apps.firstIndex(where: { $0.pid == pid }) { apps[i].windows.append(rect) } else { apps.append(AppWindows(pid: pid, windows: [rect])) }
        }
        return (apps, prompt)
    }

    /// The app's focused element, as an identity for the cache, and whether it is a password field.
    private static func focus(of pid: pid_t) -> (Int, Bool) {
        let app = AXNode.application(pid: pid)
        AXUIElementSetMessagingTimeout(app.element, 0.1)
        guard let f = app.focused else { return (0, false) }
        return (Int(truncatingIfNeeded: CFHash(f.element)), f.isSecure)
    }

    /// One app's password fields, within its own budget.
    static func scan(pid: pid_t, deadline: Double = deadlinePerApp) -> MaskScan {
        ManualAccessibility.enable(pid)
        let until = Date().addingTimeInterval(deadline)
        var budget = maxNodesPerApp
        let root = AXNode.application(pid: pid)
        var stack = root.windows
        var out: [[Double]] = []
        func add(_ n: AXNode) -> Bool {
            guard let f = n.frame, f.width > 0, f.height > 0, f.minX.isFinite, f.minY.isFinite else { return false }
            out.append([Double(f.minX), Double(f.minY), Double(f.width), Double(f.height)])
            return true
        }
        while let n = stack.popLast() {
            if budget <= 0 || Date() >= until { return .incomplete }
            budget -= 1
            // Role, subrole and children in one round trip; a node whose role
            // can't be read is read again alone, for the error it gives.
            let a = n.batch([kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute])
            var roleS = a.string(kAXRoleAttribute)
            if roleS.isEmpty {
                let role = n.read(kAXRoleAttribute)
                if role.error != .success && role.error != .noValue && role.error != .attributeUnsupported {
                    if role.error == .invalidUIElement { continue }  // closed meanwhile
                    return .failed
                }
                roleS = (role.value as? String) ?? ""
            }
            if ElementNaming.isSecure(role: roleS, subrole: a.string(kAXSubroleAttribute)) {
                if !add(n) { return .failed }  // a password field we can't place can't be masked
                continue
            }
            if roleS == "AXWebArea", let fields = searchTextFields(n) {
                for f in fields where f.isSecure { if !add(f) { return .failed } }
                budget -= fields.count
                continue
            }
            stack.append(contentsOf: a.values[kAXChildrenAttribute] == nil ? n.children : a.children)
        }
        return .complete(out)
    }

    /// A web page's text fields through AXUIElementsForSearchPredicate, or nil
    /// where the browser doesn't support it (the page is then walked).
    static func searchTextFields(_ page: AXNode) -> [AXNode]? {
        let predicate: [String: Any] = [
            "AXSearchKey": "AXTextFieldSearchKey", "AXResultsLimit": 500, "AXDirection": "AXDirectionNext",
            "AXVisibleOnly": false, "AXImmediateDescendantsOnly": false,
        ]
        var v: CFTypeRef?
        let err = AXUIElementCopyParameterizedAttributeValue(page.element, "AXUIElementsForSearchPredicate" as CFString,
                                                             predicate as CFDictionary, &v)
        guard err == .success, let arr = v as? [AXUIElement], arr.count < 500 else { return nil }
        return arr.map(AXNode.init)
    }
}
