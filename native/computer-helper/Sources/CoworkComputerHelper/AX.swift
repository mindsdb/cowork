// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import ApplicationServices
import ComputerCore

/// Thin, fail-soft wrapper over the Accessibility API.
struct AXNode {
    let element: AXUIElement

    init(_ element: AXUIElement) { self.element = element }

    static func application(pid: pid_t) -> AXNode {
        let n = AXNode(AXUIElementCreateApplication(pid))
        AXUIElementSetMessagingTimeout(n.element, 0.25)
        return n
    }

    static var systemWide: AXNode { AXNode(AXUIElementCreateSystemWide()) }

    func read(_ name: String) -> (value: CFTypeRef?, error: AXError) {
        var value: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return (value, err)
    }

    func attr(_ name: String) -> CFTypeRef? {
        let r = read(name)
        return r.error == .success ? r.value : nil
    }

    func string(_ name: String) -> String? {
        guard let v = attr(name) else { return nil }
        if let s = v as? String { return s }
        if let n = v as? NSNumber { return n.stringValue }
        return nil
    }

    var role: String { string(kAXRoleAttribute) ?? "" }
    var subrole: String { string(kAXSubroleAttribute) ?? "" }
    var title: String { string(kAXTitleAttribute) ?? "" }
    var identifier: String { string(kAXIdentifierAttribute) ?? "" }
    var label: String { string(kAXDescriptionAttribute) ?? "" }
    var placeholder: String { string("AXPlaceholderValue") ?? "" }
    var value: String? { string(kAXValueAttribute) }
    var enabled: Bool { (attr(kAXEnabledAttribute) as? Bool) ?? true }
    var pid: pid_t {
        var p: pid_t = 0
        AXUIElementGetPid(element, &p)
        return p
    }

    func node(_ name: String) -> AXNode? {
        guard let v = attr(name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
        return AXNode(v as! AXUIElement)
    }

    var children: [AXNode] {
        guard let arr = attr(kAXChildrenAttribute) as? [AXUIElement] else { return [] }
        return arr.map(AXNode.init)
    }

    var parent: AXNode? { node(kAXParentAttribute) }
    var focused: AXNode? { node(kAXFocusedUIElementAttribute) }

    var windows: [AXNode] {
        var out = (attr(kAXWindowsAttribute) as? [AXUIElement] ?? []).map(AXNode.init)
        for case let w? in [node(kAXMainWindowAttribute), node(kAXFocusedWindowAttribute)]
            where !out.contains(where: { CFEqual($0.element, w.element) }) { out.append(w) }
        return out
    }

    /// Frame in Quartz global points (top-left origin).
    var frame: CGRect? {
        guard let p = attr(kAXPositionAttribute), let s = attr(kAXSizeAttribute),
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero
        var size = CGSize.zero
        AXValueGetValue(p as! AXValue, .cgPoint, &point)
        AXValueGetValue(s as! AXValue, .cgSize, &size)
        return CGRect(origin: point, size: size)
    }

    var actions: [String] {
        var names: CFArray?
        guard AXUIElementCopyActionNames(element, &names) == .success, let arr = names as? [String] else { return [] }
        return arr
    }

    func isSettable(_ name: String) -> Bool {
        var settable = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, name as CFString, &settable) == .success && settable.boolValue
    }

    @discardableResult func perform(_ action: String) -> Bool {
        AXUIElementPerformAction(element, action as CFString) == .success
    }

    @discardableResult func set(_ name: String, _ value: CFTypeRef) -> Bool {
        AXUIElementSetAttributeValue(element, name as CFString, value) == .success
    }

    var isSecure: Bool { ElementNaming.isSecure(role: role, subrole: subrole) }

    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]
    static let pressRoles: Set<String> = [
        "AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton",
        "AXLink", "AXDisclosureTriangle", "AXMenuBarItem", "AXTab",
    ]

    var isText: Bool { Self.textRoles.contains(role) }

    func snapshot() -> ElementSnapshot? {
        let r = role
        guard !r.isEmpty, let f = frame else { return nil }
        let name = [title, label, placeholder, identifier].joined(separator: "\u{1F}")
        return ElementSnapshot(role: r, name: name, frame: [Double(f.minX), Double(f.minY), Double(f.width), Double(f.height)],
                               enabled: enabled, pid: pid)
    }
}

enum Apps {
    static func find(_ nameOrBundle: String) -> NSRunningApplication? {
        let q = nameOrBundle.lowercased()
        let apps = NSWorkspace.shared.runningApplications
        return apps.first { $0.bundleIdentifier?.lowercased() == q }
            ?? apps.first { $0.localizedName?.lowercased() == q }
            ?? apps.first { $0.executableURL?.lastPathComponent.lowercased() == q }
    }

    static var frontmost: NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

    /// The owner of the topmost normal window under a global point.
    static func pidAt(_ p: CGPoint) -> pid_t? {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        for w in info {
            guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
                  let pid = w[kCGWindowOwnerPID as String] as? pid_t,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
            let alpha = w[kCGWindowAlpha as String] as? Double ?? 1
            if alpha <= 0.01 { continue }
            let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
            if r.contains(p) { return pid }
        }
        return nil
    }
}

/// Chromium and Electron apps expose their accessibility tree only when
/// asked. The helper asks the apps it reads, and sets each back when it exits.
enum ManualAccessibility {
    private static var enabled = Set<pid_t>()
    private static let lock = NSLock()

    static func enable(_ pid: pid_t) {
        lock.lock()
        let fresh = enabled.insert(pid).inserted
        lock.unlock()
        guard fresh else { return }
        AXNode.application(pid: pid).set("AXManualAccessibility", kCFBooleanTrue)
    }

    static func restoreAll() {
        lock.lock()
        let pids = enabled
        enabled.removeAll()
        lock.unlock()
        for pid in pids where NSRunningApplication(processIdentifier: pid) != nil {
            AXNode.application(pid: pid).set("AXManualAccessibility", kCFBooleanFalse)
        }
    }
}
