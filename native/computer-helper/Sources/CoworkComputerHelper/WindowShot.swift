import AppKit
import ComputerCore
import CoreImage
import ScreenCaptureKit

/// Contract v1.1: one app's window, for `observe` with `window: true` and
/// for the display `frame: false` reads. Only that window is captured, never
/// the screen; password fields in it are blacked out, or the frame is held.
enum WindowShot {
    static let maxEdge = 768

    /// The frontmost normal window of `pid` (front to back, on screen): its
    /// CGWindowID and its bounds in global points.
    static func front(of pid: pid_t) -> (id: CGWindowID, bounds: CGRect)? {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        for w in info {
            guard let owner = w[kCGWindowOwnerPID as String] as? pid_t, owner == pid,
                  let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
                  let num = w[kCGWindowNumber as String] as? CGWindowID,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
            let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
            if r.width < 40 || r.height < 40 { continue }
            return (num, r)
        }
        return nil
    }

    /// The display a window (or the pointer, without one) is on.
    static func display(for bounds: CGRect?) -> DisplayGeometry {
        let all = Displays.all()
        if let b = bounds, let d = all.first(where: { $0.contains(Double(b.midX), Double(b.midY)) }) { return d }
        let under = Displays.underPointer()
        return all.first { $0.id == under } ?? Displays.geometry(CGMainDisplayID())
    }

    /// The window as a pseudo display: frame pixels map to its own bounds.
    static func geometry(_ bounds: CGRect, on display: DisplayGeometry) -> DisplayGeometry {
        DisplayGeometry(id: display.id, x: Double(bounds.minX), y: Double(bounds.minY),
                        widthPt: Double(bounds.width), heightPt: Double(bounds.height), scale: display.scale)
    }

    /// The window's picture, long edge at most `edge`. macOS 14 and later (ScreenCaptureKit's screenshot).
    static func image(_ id: CGWindowID, geometry g: DisplayGeometry, edge: Int) async throws -> CGImage? {
        guard #available(macOS 14.0, *) else { return nil }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let win = content.windows.first(where: { $0.windowID == id }) else { return nil }
        let cfg = SCStreamConfiguration()
        let (w, h) = Mapping.frameSize(widthPt: g.widthPt, heightPt: g.heightPt, scale: g.scale, maxEdge: edge)
        cfg.width = w
        cfg.height = h
        cfg.showsCursor = false
        return try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: win), configuration: cfg)
    }
}
