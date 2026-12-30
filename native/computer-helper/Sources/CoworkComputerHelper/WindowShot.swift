import AppKit
import ComputerCore
import CoreImage
import ScreenCaptureKit

/// Contract v1.1: one app's window, for `observe` with `window: true` and
/// for the display `frame: false` reads. Only that window is captured, never
/// the screen; password fields in it are blacked out, or the frame is held.
enum WindowShot {
    static let maxEdge = 768

    /// The window of `pid` a step works in: the one its focused (or main)
    /// accessibility window is, picked out by place and size; else its largest
    /// normal window on screen. Its CGWindowID and bounds in global points.
    static func front(of pid: pid_t) -> (id: CGWindowID, bounds: CGRect)? {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        var mine: [(CGWindowID, CGRect)] = []
        for w in info {
            guard let owner = w[kCGWindowOwnerPID as String] as? pid_t, owner == pid,
                  let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
                  let num = w[kCGWindowNumber as String] as? CGWindowID,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
            let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
            if r.width < 40 || r.height < 40 { continue }
            mine.append((num, r))
        }
        let app = AXNode.application(pid: pid)
        for case let w? in [app.node(kAXFocusedWindowAttribute), app.node(kAXMainWindowAttribute)] {
            guard let f = w.frame else { continue }
            let near = { (a: CGFloat, b: CGFloat) in abs(a - b) <= 2 }
            if let hit = mine.first(where: { near($0.1.minX, f.minX) && near($0.1.minY, f.minY) && near($0.1.width, f.width) && near($0.1.height, f.height) }) {
                return hit
            }
        }
        return mine.max { $0.1.width * $0.1.height < $1.1.width * $1.1.height }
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
