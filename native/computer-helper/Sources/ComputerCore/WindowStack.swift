import CoreGraphics

/// One on-screen window as CGWindowListCopyWindowInfo lists it, front to back.
public struct ListedWindow: Sendable {
    public let pid: Int32
    public let layer: Int
    public let bounds: CGRect
    public let alpha: Double
    /// kCGWindowSharingState: 0 (none) for a content-protected window.
    public let sharing: Int

    public init(pid: Int32, layer: Int, bounds: CGRect, alpha: Double, sharing: Int) {
        self.pid = pid; self.layer = layer; self.bounds = bounds; self.alpha = alpha; self.sharing = sharing
    }
}

public enum WindowStack {
    /// The owner of the topmost window under `point`, at any layer: dialogs,
    /// sheets, popup and context menus sit above layer 0. Left out: windows
    /// that can't be seen (alpha ~0) and content-protected ones (sharing
    /// none): the talk widget's display-wide, click-through panel, whose pill
    /// the act guards by its own rect.
    public static func ownerAt(_ point: CGPoint, in windows: [ListedWindow]) -> Int32? {
        for w in windows where w.alpha > 0.01 && w.sharing != 0 && w.bounds.contains(point) {
            return w.pid
        }
        return nil
    }
}

/// One app window the person can see, as `windows` (contract v1.4) lists it.
public struct VisibleWindow: Sendable, Equatable {
    public let pid: Int32
    public let app: String
    public let title: String
    public let bounds: CGRect

    public init(pid: Int32, app: String, title: String, bounds: CGRect) {
        self.pid = pid; self.app = app; self.title = title; self.bounds = bounds
    }
}

extension WindowStack {
    /// The normal app windows on screen, front to back: layer 0, visible
    /// (alpha above ~0), at least 50 pt each way. A minimised window or one on
    /// another Space isn't in an on-screen list to begin with.
    public static func appWindows(_ info: [[String: Any]]) -> [VisibleWindow] {
        info.compactMap { w in
            guard (w["kCGWindowLayer"] as? Int ?? -1) == 0,
                  (w["kCGWindowAlpha"] as? Double ?? 1) > 0.01,
                  let pid = (w["kCGWindowOwnerPID"] as? Int).map({ Int32($0) }),
                  let b = w["kCGWindowBounds"] as? [String: Double],
                  (b["Width"] ?? 0) >= 50, (b["Height"] ?? 0) >= 50 else { return nil }
            return VisibleWindow(
                pid: pid,
                app: w["kCGWindowOwnerName"] as? String ?? "",
                title: String((w["kCGWindowName"] as? String ?? "").prefix(200)),
                bounds: CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
            )
        }
    }
}
