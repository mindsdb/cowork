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
