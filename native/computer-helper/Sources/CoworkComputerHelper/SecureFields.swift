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
/// - Every app with a window on the captured display is scanned, within one
///   budget (nodes and time). Web pages are searched with
///   AXUIElementsForSearchPredicate where the browser supports it, which is
///   far cheaper than a walk. A scan that runs out of budget, or a read that
///   fails, holds the frame (`mask_scan_incomplete`, `ax_read_failed`).
/// - Without Accessibility nothing can be proven, so frames are held.
final class SecureFieldMask: @unchecked Sendable {
    enum Verdict: Equatable {
        case mask([CGRect])
        case hold(String)  // the contract's frames_held reason
    }

    static let maxNodes = 8000
    static let deadline = 0.6
    static let cacheFor = 0.4

    private let lock = NSLock()
    private var last: (pids: [pid_t], at: Date, decision: MaskDecision)?
    private let excluded: Set<pid_t>

    init(excluded: Set<pid_t> = []) { self.excluded = excluded }

    func verdict(display: DisplayGeometry) -> Verdict {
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
            case .noValue, .attributeUnsupported:
                break
            case .apiDisabled:
                return .hold("accessibility_off")
            default:
                return .hold("ax_read_failed")
            }
        case .noValue, .attributeUnsupported, .cannotComplete:
            break  // no focused app (the desktop), or one slow to answer: the scans below cover every app
        case .apiDisabled:
            return .hold("accessibility_off")
        default:
            return .hold("ax_read_failed")
        }
        switch scanned(Self.visiblePids(on: display, excluding: excluded)) {
        case .hold(let why): return .hold(why)
        case .mask(let rects): return .mask(out + rects.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) })
        }
    }

    /// The apps with a window on the display, frontmost first.
    static func visiblePids(on display: DisplayGeometry, excluding: Set<pid_t>) -> [pid_t] {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return [] }
        let area = CGRect(x: display.x, y: display.y, width: display.widthPt, height: display.heightPt)
        var pids: [pid_t] = []
        for w in info {
            guard let pid = w[kCGWindowOwnerPID as String] as? pid_t, !excluding.contains(pid), !pids.contains(pid),
                  let layer = w[kCGWindowLayer as String] as? Int, layer < 1000,
                  (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
            let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
            if r.width >= 2, r.height >= 2, r.intersects(area) { pids.append(pid) }
        }
        return pids
    }

    private func scanned(_ pids: [pid_t]) -> MaskDecision {
        lock.lock()
        if let last, last.pids == pids, Date().timeIntervalSince(last.at) < Self.cacheFor {
            lock.unlock()
            return last.decision
        }
        lock.unlock()
        let decision = Self.scan(pids: pids)
        lock.lock()
        last = (pids, Date(), decision)
        lock.unlock()
        return decision
    }

    /// Every app's password fields, within one budget for them all.
    static func scan(pids: [pid_t]) -> MaskDecision {
        let started = Date()
        var budget = maxNodes
        var scans: [MaskScan] = []
        for pid in pids {
            scans.append(scan(pid: pid, budget: &budget, until: started.addingTimeInterval(deadline)))
            if case .complete = scans.last! { continue }
            break
        }
        return MaskDecision.combine(scans)
    }

    static func scan(pid: pid_t, budget: inout Int, until: Date) -> MaskScan {
        ManualAccessibility.enable(pid)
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
            let role = n.read(kAXRoleAttribute)
            if role.error != .success && role.error != .noValue && role.error != .attributeUnsupported {
                // A window that closed meanwhile is fine; anything else can't be proven.
                if role.error == .invalidUIElement { continue }
                return .failed
            }
            let roleS = (role.value as? String) ?? ""
            if ElementNaming.isSecure(role: roleS, subrole: n.subrole) {
                if !add(n) { return .failed }  // a password field we can't place can't be masked
                continue
            }
            if roleS == "AXWebArea", let fields = searchTextFields(n) {
                for f in fields where f.isSecure { if !add(f) { return .failed } }
                budget -= fields.count
                continue
            }
            stack.append(contentsOf: n.children)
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
