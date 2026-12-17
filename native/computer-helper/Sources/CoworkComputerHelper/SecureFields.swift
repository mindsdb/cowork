// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import ApplicationServices
import ComputerCore

/// Password fields to black out of a frame before it is encoded: their
/// bounds only, never their values.
///
/// - The focused element fails closed: when it is a password field without
///   bounds, or it cannot be read (an AX error other than "no value"), the
///   frame is held and not sent.
/// - Other password fields in the front app are best effort: a bounded scan
///   (node count and deadline), refreshed at most every half second.
/// - Without Accessibility nothing can be proven, so frames are held.
final class SecureFieldMask: @unchecked Sendable {
    enum Verdict: Equatable {
        case mask([CGRect])
        case hold(String)  // the contract's frames_held reason
    }

    private let lock = NSLock()
    private var last: (pid: pid_t, at: Date, rects: [CGRect])?
    private var scanning = false

    func verdict(frontPid: pid_t?) -> Verdict {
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
            // No focused app (the desktop), or one that does not answer at once: the scan below covers the front app.
            break
        case .apiDisabled:
            return .hold("accessibility_off")
        default:
            return .hold("ax_read_failed")
        }
        if let pid = frontPid { out += scanned(pid) }
        return .mask(out)
    }

    /// The last scan of `pid`, refreshed in the background when it is older than 0.5 s.
    private func scanned(_ pid: pid_t) -> [CGRect] {
        lock.lock()
        let known = last?.pid == pid ? last?.rects ?? [] : []
        let due = !scanning && (last?.pid != pid || Date().timeIntervalSince(last?.at ?? .distantPast) >= 0.5)
        if due { scanning = true }
        lock.unlock()
        if due {
            if last?.pid != pid {
                // First look at this app: scan now, so its first frame is masked too.
                let rects = Self.scan(pid: pid)
                lock.lock()
                last = (pid, Date(), rects)
                scanning = false
                lock.unlock()
                return rects
            }
            DispatchQueue.global(qos: .utility).async { [self] in
                let rects = Self.scan(pid: pid)
                lock.lock()
                last = (pid, Date(), rects)
                scanning = false
                lock.unlock()
            }
        }
        return known
    }

    static func scan(pid: pid_t, maxNodes: Int = 1500, deadline: Double = 0.3) -> [CGRect] {
        ManualAccessibility.enable(pid)
        let root = AXNode.application(pid: pid)
        let started = Date()
        var stack = root.windows
        var out: [CGRect] = []
        var seen = 0
        while let n = stack.popLast(), seen < maxNodes, Date().timeIntervalSince(started) < deadline {
            seen += 1
            if n.isSecure {
                if let f = n.frame, f.width > 0, f.height > 0 { out.append(f) }
                continue
            }
            stack.append(contentsOf: n.children)
        }
        return out
    }
}
