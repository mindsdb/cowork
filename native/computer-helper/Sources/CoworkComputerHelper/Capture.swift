// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import ComputerCore
import CoreImage
import CoreMedia
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum Displays {
    static func geometry(_ id: CGDirectDisplayID) -> DisplayGeometry {
        let b = CGDisplayBounds(id)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(id), b.width > 0 { scale = Double(mode.pixelWidth) / Double(b.width) }
        return DisplayGeometry(id: id, x: Double(b.minX), y: Double(b.minY), widthPt: Double(b.width), heightPt: Double(b.height), scale: scale)
    }

    static func all() -> [DisplayGeometry] {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
        return ids.prefix(Int(count)).map(geometry)
    }

    static func json(_ d: DisplayGeometry) -> [String: Any] {
        ["id": d.id, "x": d.x, "y": d.y, "width_pt": d.widthPt, "height_pt": d.heightPt, "scale": d.scale,
         "main": d.id == CGMainDisplayID()]
    }

    /// The display under the pointer.
    static func underPointer() -> CGDirectDisplayID {
        let p = CGEvent(source: nil)?.location ?? .zero
        return all().first { $0.contains(Double(p.x), Double(p.y)) }?.id ?? CGMainDisplayID()
    }
}

/// One encoded, masked frame.
struct Frame {
    var seq: Int
    /// Which run of the stream took it: a restart or a display switch starts a new one.
    var capture: Int
    var capturedAt: Double
    var width: Int
    var height: Int
    var display: DisplayGeometry
    var changedRect: [Int]?
    var jpeg: Data
}

/// Change-gated ScreenCaptureKit capture of one display at up to 4 fps, long
/// edge 1280, JPEG 0.7. A frame is kept only when the luma gate sees a
/// change; password fields are blacked out, or the frame is held. The last
/// 8 frames and their geometry stay in a ring. The stream runs only while
/// someone observes: it stops after `idleStop` seconds without an observe,
/// so the screen-recording indicator goes away.
final class Capturer: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    static let maxFPS = 4
    static let jpegQuality = 0.7
    static let idleStop = 45.0

    let excludePids: [pid_t]
    let mask: SecureFieldMask
    private let queue = DispatchQueue(label: "cowork.capture")
    private let ci = CIContext(options: [.cacheIntermediates: false])
    private let cond = NSCondition()

    // Guarded by cond.
    private var ring = Ring<Frame>(capacity: 8)
    private var seq = 0
    private var generation = 0
    private(set) var held: (reason: String, since: Double)?

    // Capture queue state.
    private var stream: SCStream?
    private var displayID: CGDirectDisplayID = 0
    private var display = DisplayGeometry(id: 0, x: 0, y: 0, widthPt: 0, heightPt: 0, scale: 1)
    private var maxEdge = 1280
    private var gate = FrameGate()
    private var lastRaw: CGImage?
    private var lastObserve = Date()
    private var timer: DispatchSourceTimer?
    private var starting = false

    init(excludePids: [pid_t]) {
        self.excludePids = excludePids
        self.mask = SecureFieldMask(excluded: Set(excludePids))
    }

    var running: Bool { queue.sync { stream != nil } }

    /// Makes sure the stream captures `id` with frames of at most `maxEdge`; returns once it runs.
    func ensure(display id: CGDirectDisplayID, maxEdge edge: Int) async throws {
        let needsStart: Bool = queue.sync {
            lastObserve = Date()
            return stream == nil || displayID != id || maxEdge != edge
        }
        guard needsStart else { return }
        await stop()
        forgetFrames()
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let scDisplay = content.displays.first(where: { $0.displayID == id }) ?? content.displays.first else {
            throw NSError(domain: "computer-helper", code: 1, userInfo: [NSLocalizedDescriptionKey: "no display to capture"])
        }
        let own = content.applications.filter { excludePids.contains($0.processID) }
        let filter = SCContentFilter(display: scDisplay, excludingApplications: own, exceptingWindows: [])
        let geo = Displays.geometry(scDisplay.displayID)
        let cfg = SCStreamConfiguration()
        let (w, h) = Mapping.frameSize(widthPt: geo.widthPt, heightPt: geo.heightPt, scale: geo.scale, maxEdge: edge)
        cfg.width = w
        cfg.height = h
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(Self.maxFPS))
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = true
        cfg.queueDepth = 3
        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        // Set before the start, so the stream's very first picture counts: on a
        // still screen no later one may come.
        queue.sync {
            stream = s
            displayID = scDisplay.displayID
            display = geo
            maxEdge = edge
            gate.reset()
            lastRaw = nil
        }
        do {
            try await s.startCapture()
        } catch {
            queue.sync { if stream === s { stream = nil } }
            throw error
        }
        queue.sync { startTimer() }
    }

    /// Forgets every frame: after a restart or a display switch none of them shows the screen as it is.
    private func forgetFrames() {
        cond.lock()
        ring = Ring<Frame>(capacity: 8)
        generation += 1
        held = nil
        cond.unlock()
    }

    func stop() async {
        let s: SCStream? = queue.sync {
            timer?.cancel()
            timer = nil
            let s = stream
            stream = nil
            return s
        }
        // After the stream is dropped, so no callback of its own can add a frame back.
        forgetFrames()
        try? await s?.stopCapture()
    }

    /// The newest frame newer than `afterSeq`, waiting up to `timeout` for one;
    /// else the newest frame with `changed: false`. Nil when none exists yet.
    func frame(afterSeq: Int?, timeout: Double) -> (frame: Frame, changed: Bool)? {
        let deadline = Date().addingTimeInterval(timeout)
        cond.lock()
        defer { cond.unlock() }
        while true {
            if let newest = ring.newest?.value {
                if afterSeq == nil || newest.seq > afterSeq! { return (newest, true) }
            }
            if Date() >= deadline { break }
            _ = cond.wait(until: deadline)
        }
        return ring.newest.map { ($0.value, false) }
    }

    /// The geometry of a frame still in the ring.
    func geometry(seq: Int) -> (DisplayGeometry, Int, Int)? {
        cond.lock()
        defer { cond.unlock() }
        return ring.get(seq).map { ($0.display, $0.width, $0.height) }
    }

    /// A seq for a frame the stream didn't take (contract v1.1: `frame: false`,
    /// or a `window` frame), from the same counter, so the bridge's ring keys
    /// never collide. With the stream's run, which those frames belong to.
    func nextVirtualSeq() -> (seq: Int, capture: Int) {
        cond.lock()
        defer { cond.unlock() }
        seq += 1
        return (seq, generation)
    }

    var isEmpty: Bool {
        cond.lock()
        defer { cond.unlock() }
        return ring.newest == nil
    }

    var latestSeq: Int {
        cond.lock()
        defer { cond.unlock() }
        return seq
    }

    var holdState: (reason: String, since: Double)? {
        cond.lock()
        defer { cond.unlock() }
        return held
    }

    // MARK: Stream

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        Out.log("capture stopped: \(error.localizedDescription)")
        queue.async { [self] in
            if self.stream === stream { self.stream = nil }
        }
        forgetFrames()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        // Only the current stream's pictures: a stopped one may still call back.
        guard type == .screen, stream === self.stream, sb.isValid, let pb = sb.imageBuffer else { return }
        let info = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
        if let raw = info?[.status] as? Int, let status = SCFrameStatus(rawValue: raw), status != .complete { return }
        let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb)
        CVPixelBufferLockBaseAddress(pb, .readOnly)
        let grid = CVPixelBufferGetBaseAddress(pb).map {
            FrameGate.grid(bytes: $0, width: w, height: h, bytesPerRow: CVPixelBufferGetBytesPerRow(pb))
        }
        CVPixelBufferUnlockBaseAddress(pb, .readOnly)
        guard let grid, let changed = gate.feed(grid, width: w, height: h) else { return }
        // A copy, so the stream's buffer pool is never held.
        let img = CIImage(cvPixelBuffer: pb)
        guard let cg = ci.createCGImage(img, from: img.extent) else { return }
        lastRaw = cg
        emit(cg, changed: changed)
    }

    /// Masks and encodes `cg`, or records a hold.
    private func emit(_ cg: CGImage, changed: [Int]?) {
        let changedPts = changed.flatMap { r -> [Double]? in
            guard r.count == 4, cg.width > 0, cg.height > 0 else { return nil }
            let sx = display.widthPt / Double(cg.width), sy = display.heightPt / Double(cg.height)
            return [display.x + Double(r[0]) * sx, display.y + Double(r[1]) * sy, Double(r[2]) * sx, Double(r[3]) * sy]
        }
        switch mask.verdict(display: display, changed: changedPts) {
        case .hold(let reason):
            cond.lock()
            if held?.reason != reason { held = (reason, epochNow()) }
            cond.unlock()
            gate.reset()  // once the hold clears, the next picture counts as new
        case .mask(let fields):
            guard let jpeg = Self.encode(cg, fields: fields, display: display, context: ci) else { return }
            cond.lock()
            held = nil
            seq += 1
            ring.add(seq, Frame(seq: seq, capture: generation, capturedAt: epochNow(), width: cg.width, height: cg.height, display: display,
                                changedRect: changed, jpeg: jpeg))
            cond.broadcast()
            cond.unlock()
        }
    }

    private func startTimer() {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in
            guard let self else { return }
            // Held frames are checked again every second, so they resume without a pixel change.
            if self.holdState != nil, let raw = self.lastRaw { self.emit(raw, changed: nil) }
            if Date().timeIntervalSince(self.lastObserve) > Self.idleStop {
                Task { await self.stop() }
            }
        }
        t.resume()
        timer = t
    }

    static func encode(_ cg: CGImage, fields: [CGRect], display: DisplayGeometry, context: CIContext) -> Data? {
        var img = CIImage(cgImage: cg)
        let width = Double(cg.width), height = Double(cg.height)
        if !fields.isEmpty, display.widthPt > 0, display.heightPt > 0 {
            let sx = width / display.widthPt, sy = height / display.heightPt
            for f in fields where f.width > 0 && f.height > 0 && f.minX.isFinite && f.minY.isFinite {
                let top = (Double(f.minY) - display.y) * sy
                let px = CGRect(x: (Double(f.minX) - display.x) * sx, y: height - top - Double(f.height) * sy,
                                width: Double(f.width) * sx, height: Double(f.height) * sy)  // CI is bottom-left
                let r = px.insetBy(dx: -3, dy: -3).integral.intersection(img.extent)
                if !r.isNull && !r.isEmpty { img = CIImage(color: .black).cropped(to: r).composited(over: img) }
            }
        }
        guard let out = context.createCGImage(img, from: img.extent) else { return nil }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, out, [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary)
        return CGImageDestinationFinalize(dest) ? data as Data : nil
    }
}
