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

    /// Several attributes in one round trip (AXUIElementCopyMultipleAttributeValues):
    /// what a walk reads per node, several times faster than one call each.
    /// Attributes the element lacks are left out.
    func batch(_ names: [String]) -> AXAttrs {
        var values: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values) == .success,
              let arr = values as? [AnyObject] else { return AXAttrs(values: [:]) }
        var out: [String: CFTypeRef] = [:]
        for (i, name) in names.enumerated() where i < arr.count {
            let v = arr[i] as CFTypeRef
            if v is NSNull { continue }
            if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { continue }
            out[name] = v
        }
        return AXAttrs(values: out)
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

    /// The app's windows, the focused one first, then the main one, then the rest.
    var windowsFocusedFirst: [AXNode] {
        var out: [AXNode] = []
        for case let w? in [node(kAXFocusedWindowAttribute), node(kAXMainWindowAttribute)]
            where !out.contains(where: { CFEqual($0.element, w.element) }) { out.append(w) }
        for w in windows where !out.contains(where: { CFEqual($0.element, w.element) }) { out.append(w) }
        return out
    }

    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]
    static let pressRoles: Set<String> = [
        "AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton",
        "AXLink", "AXDisclosureTriangle", "AXMenuBarItem", "AXTab",
    ]

    var isText: Bool { Self.textRoles.contains(role) }

    /// The snapshot `snapshot()` would read, from attributes already read.
    static func snapshot(_ a: AXAttrs, pid: pid_t) -> ElementSnapshot? {
        let r = a.string(kAXRoleAttribute)
        guard !r.isEmpty, let f = a.frame else { return nil }
        let name = [a.string(kAXTitleAttribute), a.string(kAXDescriptionAttribute), a.string("AXPlaceholderValue"),
                    a.string(kAXIdentifierAttribute)].joined(separator: "\u{1F}")
        return ElementSnapshot(role: r, name: name, frame: [Double(f.minX), Double(f.minY), Double(f.width), Double(f.height)],
                               enabled: a.enabled, pid: pid)
    }

    func snapshot() -> ElementSnapshot? {
        let r = role
        guard !r.isEmpty, let f = frame else { return nil }
        let name = [title, label, placeholder, identifier].joined(separator: "\u{1F}")
        return ElementSnapshot(role: r, name: name, frame: [Double(f.minX), Double(f.minY), Double(f.width), Double(f.height)],
                               enabled: enabled, pid: pid)
    }
}

/// Attributes read in one batch (AXNode.batch).
struct AXAttrs {
    let values: [String: CFTypeRef]

    func string(_ name: String) -> String {
        guard let v = values[name] else { return "" }
        if let s = v as? String { return s }
        if let n = v as? NSNumber { return n.stringValue }
        return ""
    }

    func optionalString(_ name: String) -> String? {
        guard let v = values[name] else { return nil }
        if let s = v as? String { return s }
        if let n = v as? NSNumber { return n.stringValue }
        return nil
    }

    var enabled: Bool { (values[kAXEnabledAttribute] as? Bool) ?? true }

    var children: [AXNode] { (values[kAXChildrenAttribute] as? [AXUIElement] ?? []).map(AXNode.init) }

    /// Frame in Quartz global points (top-left origin).
    var frame: CGRect? {
        guard let p = values[kAXPositionAttribute], let s = values[kAXSizeAttribute],
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero
        var size = CGSize.zero
        AXValueGetValue(p as! AXValue, .cgPoint, &point)
        AXValueGetValue(s as! AXValue, .cgSize, &size)
        return CGRect(origin: point, size: size)
    }
}

enum Apps {
    static func find(_ nameOrBundle: String) -> NSRunningApplication? {
        let q = nameOrBundle.lowercased()
        // Never a background-only copy (a headless browser, a daemon): it has no window to act on.
        let apps = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated && $0.activationPolicy != .prohibited }
        let byBundle = apps.filter { $0.bundleIdentifier?.lowercased() == q }
        let byName = byBundle.isEmpty ? apps.filter { $0.localizedName?.lowercased() == q } : byBundle
        let found = byName.isEmpty ? apps.filter { $0.executableURL?.lastPathComponent.lowercased() == q } : byName
        let matches = AppCopies.targetable(found) { $0.activationPolicy.rawValue }
        guard matches.count > 1 else { return matches.first }
        // Several copies of the app: the one in front, on this Space, or used last; never just the first.
        let pid = FrontTruth.instance(matches.map(\.processIdentifier), front: frontmost?.processIdentifier,
                                      onScreen: windowOwners(onScreenOnly: true), windowOrder: windowOwners(onScreenOnly: false))
        return matches.first { $0.processIdentifier == pid }
    }

    /// The owners of normal windows, front to back (on this Space only, or everywhere).
    static func windowOwners(onScreenOnly: Bool) -> [pid_t] {
        let options: CGWindowListOption = onScreenOnly ? [.optionOnScreenOnly, .excludeDesktopElements] : [.optionAll, .excludeDesktopElements]
        return ((CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]]) ?? [])
            .filter { ($0[kCGWindowLayer as String] as? Int) == 0 }
            .compactMap { $0[kCGWindowOwnerPID as String] as? pid_t }
    }

    /// How many windows the app has (Accessibility: on any Space, minimised included); nil when it can't say.
    static func windowCount(_ pid: pid_t) -> Int? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.5)
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success else { return nil }
        return (value as? [AXUIElement])?.count
    }

    /// The app in front, as it is now (FrontTruth): the one Accessibility says has
    /// focus, else the owner of the topmost normal window, else NSWorkspace's,
    /// which lags an activation (up to seconds) and was the only answer before.
    static var frontmost: NSRunningApplication? {
        let pid = FrontTruth.pick(
            focused: focusedPid(),
            topWindow: topWindowOwner(excluding: [])?.processIdentifier,
            workspace: NSWorkspace.shared.frontmostApplication?.processIdentifier
        )
        guard let pid, let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else {
            return NSWorkspace.shared.frontmostApplication
        }
        return app
    }

    /// The app Accessibility says has focus; nil without the permission, or when it can't say in time.
    static func focusedPid() -> pid_t? {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.25)
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedApplicationAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        var pid: pid_t = 0
        guard AXUIElementGetPid(value as! AXUIElement, &pid) == .success, pid > 0 else { return nil }
        return pid
    }

    /// The frontmost app, or, when it is one of `excluded` (this app's own),
    /// the regular app owning the topmost normal window below it.
    static func frontmostOther(excluding excluded: Set<pid_t>) -> NSRunningApplication? {
        if let f = frontmost, !excluded.contains(f.processIdentifier) { return f }
        return topWindowOwner(excluding: excluded)
    }

    /// The regular app owning the topmost normal window on screen, none of `excluded`.
    static func topWindowOwner(excluding excluded: Set<pid_t>) -> NSRunningApplication? {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        for w in info {
            guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
                  let pid = w[kCGWindowOwnerPID as String] as? pid_t, !excluded.contains(pid),
                  (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat],
                  (b["Width"] ?? 0) >= 50, (b["Height"] ?? 0) >= 50,
                  let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular else { continue }
            return app
        }
        return nil
    }

    /// The regular apps that run, the front one first, then those with a window on
    /// this Space, then the rest: on other Spaces, full screen, hidden or minimised
    /// (contract v1.7 `windows.running`). Owners of windows anywhere count too.
    static func running(front: NSRunningApplication?, onScreen: [pid_t], excluding excluded: Set<pid_t>) -> [NSRunningApplication] {
        let all = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
            .filter { ($0[kCGWindowLayer as String] as? Int) == 0 }
            .compactMap { $0[kCGWindowOwnerPID as String] as? pid_t }
        let listed = NSWorkspace.shared.runningApplications.map(\.processIdentifier)
        return FrontTruth.running(front: front?.processIdentifier, onScreen: onScreen, others: listed + all, excluded: excluded)
            .compactMap { NSRunningApplication(processIdentifier: $0) }
            .filter { $0.activationPolicy == .regular && !$0.isTerminated }
    }

    /// The owner of the topmost window under a global point, at any layer (WindowStack.ownerAt).
    static func pidAt(_ p: CGPoint) -> pid_t? {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        let windows: [ListedWindow] = info.compactMap { w in
            guard let pid = w[kCGWindowOwnerPID as String] as? pid_t,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { return nil }
            return ListedWindow(
                pid: pid, layer: w[kCGWindowLayer as String] as? Int ?? 0,
                bounds: CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0),
                alpha: w[kCGWindowAlpha as String] as? Double ?? 1,
                sharing: w[kCGWindowSharingState as String] as? Int ?? 1
            )
        }
        return WindowStack.ownerAt(p, in: windows)
    }
}

/// Chromium and Electron apps expose their page's accessibility tree only
/// when asked: AXManualAccessibility for Electron (Slack, VS Code, Discord,
/// Notion), AXEnhancedUserInterface for a Chromium browser (Chrome, Edge,
/// Brave, Arc), which ignores the first. The helper asks each app it reads,
/// once, and sets back on exit what it turned on (a browser that had it on
/// already is left as it was).
enum ManualAccessibility {
    private static var enabled: [pid_t: String] = [:]
    private static var asked = Set<pid_t>()
    private static let lock = NSLock()

    /// Turns the app's web content on. True the first time for this pid,
    /// when a read should wait for the tree (`settle`).
    @discardableResult
    static func enable(_ pid: pid_t) -> Bool {
        lock.lock()
        let fresh = asked.insert(pid).inserted
        lock.unlock()
        guard fresh else { return false }
        let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
        let name = WebContent.attribute(bundle: bundle)
        let app = AXNode.application(pid: pid)
        if (app.attr(name) as? Bool) == true { return false }
        // Chrome answers an error even as it turns the tree on; an app that
        // isn't Electron refuses AXManualAccessibility and has nothing to wait for.
        guard app.set(name, kCFBooleanTrue) || name == "AXEnhancedUserInterface" else { return false }
        lock.lock()
        enabled[pid] = name
        lock.unlock()
        return true
    }

    /// After a first `enable`: waits until the focused window holds a page
    /// (an AXWebArea), up to the app's settle time; an Electron app's fixed
    /// short wait. Never long for an app with no page.
    static func settle(_ pid: pid_t) {
        let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
        let most = WebContent.settle(bundle: bundle)
        guard WebContent.chromiumBrowsers.contains(bundle) else {
            Thread.sleep(forTimeInterval: most)
            return
        }
        let until = Date().addingTimeInterval(most)
        repeat {
            if hasPage(pid) { return }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < until
    }

    private static func hasPage(_ pid: pid_t) -> Bool {
        guard let window = AXNode.application(pid: pid).windowsFocusedFirst.first else { return true }
        var stack = [window]
        var budget = 3000
        while let n = stack.popLast(), budget > 0 {
            budget -= 1
            let a = n.batch([kAXRoleAttribute, kAXChildrenAttribute])
            if a.string(kAXRoleAttribute) == "AXWebArea" { return true }
            stack += a.children
        }
        return false
    }

    static func restoreAll() {
        lock.lock()
        let set = enabled
        enabled.removeAll()
        asked.removeAll()
        lock.unlock()
        for (pid, name) in set where NSRunningApplication(processIdentifier: pid) != nil {
            AXNode.application(pid: pid).set(name, kCFBooleanFalse)
        }
    }
}
