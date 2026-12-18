// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// A display in Quartz global points: origin at the main display's top-left,
/// Y down; secondary displays sit at their bounds origin (which can be negative).
public struct DisplayGeometry: Equatable, Sendable, Codable {
    public var id: UInt32
    public var x: Double
    public var y: Double
    public var widthPt: Double
    public var heightPt: Double
    public var scale: Double

    public init(id: UInt32, x: Double, y: Double, widthPt: Double, heightPt: Double, scale: Double) {
        self.id = id
        self.x = x
        self.y = y
        self.widthPt = widthPt
        self.heightPt = heightPt
        self.scale = scale
    }

    public func contains(_ gx: Double, _ gy: Double) -> Bool {
        gx >= x && gx < x + widthPt && gy >= y && gy < y + heightPt
    }
}

/// Frame pixels <-> Quartz global points. Retina is handled by mapping to
/// points, never to backing pixels. The contract's formula:
/// `gx = display.x + (cx + 0.5) * width_pt / frame.width`.
public struct Mapping: Equatable, Sendable {
    public var shotW: Int
    public var shotH: Int
    public var display: DisplayGeometry

    public init(shotW: Int, shotH: Int, display: DisplayGeometry) {
        self.shotW = max(1, shotW)
        self.shotH = max(1, shotH)
        self.display = display
    }

    /// Size of a frame whose long edge is capped at `maxEdge` pixels.
    public static func frameSize(widthPt: Double, heightPt: Double, scale: Double, maxEdge: Int = 1280) -> (Int, Int) {
        let pw = widthPt * scale, ph = heightPt * scale
        let long = max(pw, ph)
        let k = long > Double(maxEdge) ? Double(maxEdge) / long : 1.0
        return (max(1, Int((pw * k).rounded())), max(1, Int((ph * k).rounded())))
    }

    /// Whether a frame pixel lies on the frame. Out-of-bounds points are
    /// rejected, never clamped.
    public func onFrame(_ x: Double, _ y: Double) -> Bool {
        x >= 0 && y >= 0 && x < Double(shotW) && y < Double(shotH)
    }

    public func toGlobal(_ x: Double, _ y: Double) -> (x: Double, y: Double) {
        let gx = display.x + (x + 0.5) * display.widthPt / Double(shotW)
        let gy = display.y + (y + 0.5) * display.heightPt / Double(shotH)
        return ((gx * 10).rounded() / 10, (gy * 10).rounded() / 10)
    }

    /// Global point -> frame pixel, or nil when it is not on this display.
    public func toShot(_ gx: Double, _ gy: Double) -> (x: Int, y: Int)? {
        let lx = gx - display.x, ly = gy - display.y
        guard lx >= 0, lx < display.widthPt, ly >= 0, ly < display.heightPt else { return nil }
        return (Int(lx * Double(shotW) / display.widthPt), Int(ly * Double(shotH) / display.heightPt))
    }

    /// A global rect (points) as a frame-pixel rect, clipped to the frame; nil when off the frame.
    public func rectToShot(x: Double, y: Double, w: Double, h: Double) -> (x: Int, y: Int, w: Int, h: Int)? {
        let sx = Double(shotW) / display.widthPt, sy = Double(shotH) / display.heightPt
        let x0 = max(0, (x - display.x) * sx), y0 = max(0, (y - display.y) * sy)
        let x1 = min(Double(shotW), (x + w - display.x) * sx), y1 = min(Double(shotH), (y + h - display.y) * sy)
        guard x1 > x0, y1 > y0 else { return nil }
        return (Int(x0.rounded()), Int(y0.rounded()), max(1, Int((x1 - x0).rounded())), max(1, Int((y1 - y0).rounded())))
    }
}
