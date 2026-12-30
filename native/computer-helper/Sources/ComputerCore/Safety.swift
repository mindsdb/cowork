// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// Every CGEvent the helper posts carries this in eventSourceUserData ("COWK"),
/// so the listen-only tap can tell our input from the person's.
public let coworkEventTag: Int64 = 0x434F_574B

/// Esc twice within `window` seconds stops everything.
public struct KillSwitch: Sendable {
    public var window: Double
    public private(set) var lastEscape: Double?

    public init(window: Double = 1.0) { self.window = window }

    /// Feeds an Esc key-down at `t` (seconds). True when this one triggers the stop.
    public mutating func onEscape(at t: Double) -> Bool {
        if let last = lastEscape, t - last >= 0, t - last <= window {
            lastEscape = nil
            return true
        }
        lastEscape = t
        return false
    }

    public mutating func reset() { lastEscape = nil }
}

/// What the listen-only tap saw, reduced to what the arbiter needs.
public struct ObservedInput: Equatable, Sendable {
    public enum Kind: String, Sendable { case keyDown, keyUp, flagsChanged, mouseDown, mouseUp, mouseMove, mouseDrag, scroll }
    public var kind: Kind
    public var keyCode: UInt16?
    public var userData: Int64
    public var time: Double
    /// Modifier state after a `flagsChanged` event (device-independent bits).
    public var flags: UInt64?

    public init(kind: Kind, keyCode: UInt16? = nil, userData: Int64 = 0, time: Double, flags: UInt64? = nil) {
        self.kind = kind
        self.keyCode = keyCode
        self.userData = userData
        self.time = time
        self.flags = flags
    }

    public var isOurs: Bool { userData == coworkEventTag }
}

/// What the person's input means for a running task (the contract's stop rules).
///
/// - Our own tagged events are ignored.
/// - Esc twice within 1 s while busy or armed (a voice call is live, or voice work is pending: main says so):
///   `.escape`. The pair counts when either Esc came while busy or armed, so a first Esc that stopped a step
///   as a takeover still makes the second one Esc twice. With no call and no work, nothing is stopped and no
///   stop is left pending for the next task: Esc stays the person's own key.
/// - While busy, a key down, a mouse down, a scroll, a changed modifier
///   state, or 3 mouse moves within 0.25 s: `.userInput`.
/// - A flagsChanged that leaves the modifier state as it was changes nothing
///   (keyboard remappers post those when the front app changes).
public struct InputArbiter: Sendable {
    public enum Decision: Equatable, Sendable { case ignore, userInput, escape }

    public var killSwitch = KillSwitch()
    public var moveThreshold = 3
    public var moveWindow = 0.25
    private var moves: [Double] = []
    public private(set) var lastFlags: UInt64 = 0
    /// Whether the pair's first Esc came while busy or armed.
    private var firstCounted = false

    public init() {}

    public mutating func observe(_ e: ObservedInput, busy: Bool, armed: Bool = false) -> Decision {
        if e.isOurs { return .ignore }
        if e.kind == .flagsChanged, let f = e.flags {
            let unchanged = f == lastFlags
            lastFlags = f
            if unchanged { return .ignore }
        }
        if e.kind == .keyDown, e.keyCode == Keys.escapeKeyCode {
            let live = busy || armed
            if killSwitch.onEscape(at: e.time) {
                let counted = live || firstCounted
                firstCounted = false
                return counted ? .escape : .ignore
            }
            firstCounted = live
            return busy ? .userInput : .ignore
        }
        guard busy else { return .ignore }
        switch e.kind {
        case .keyDown, .mouseDown, .scroll, .mouseDrag, .flagsChanged:
            return .userInput
        case .mouseMove:
            moves = moves.filter { e.time - $0 <= moveWindow } + [e.time]
            return moves.count >= moveThreshold ? .userInput : .ignore
        case .keyUp, .mouseUp:
            return .ignore
        }
    }
}

/// The stop state the contract describes: set by Esc twice, a takeover or
/// /stop; refuses the next /act until /observe clears it.
public enum StopState: String, Sendable { case escape, userInput = "user_input", stopRequest = "stop_request" }

/// The pending stop, kept until an /observe takes it: that observe reports it
/// in its `stopped` field and clears it, so a stop is never lost silently.
/// Esc twice wins over a takeover or a /stop that came first.
public struct StopLatch: Sendable {
    public private(set) var pending: StopState?

    public init() {}

    /// Records a stop. Returns true when it is news: none was pending, or Esc twice takes over a takeover or a
    /// /stop (the first Esc of a pair is a takeover while busy; the pair must still be heard).
    @discardableResult
    public mutating func set(_ s: StopState) -> Bool {
        let news = pending == nil || (s == .escape && pending != .escape)
        if pending == nil || s == .escape { pending = s }
        return news
    }

    /// The pending stop, cleared.
    public mutating func take() -> StopState? {
        defer { pending = nil }
        return pending
    }
}

/// Whether a frame may go out, from the password-field scans of every app
/// shown in it. Any scan that stopped at its budget, or failed, holds the
/// frame: nothing proves an unmasked password field is not on screen.
public enum MaskScan: Equatable, Sendable {
    /// Finished: the password fields found, as x, y, w, h in global points.
    case complete([[Double]])
    /// Stopped at its node or time budget.
    case incomplete
    /// An accessibility read failed.
    case failed
}

public enum MaskDecision: Equatable, Sendable {
    case mask([[Double]])
    case hold(String)

    public static func combine(_ scans: [MaskScan]) -> MaskDecision {
        var rects: [[Double]] = []
        for scan in scans {
            switch scan {
            case .complete(let r): rects += r
            case .incomplete: return .hold("mask_scan_incomplete")
            case .failed: return .hold("ax_read_failed")
            }
        }
        return .mask(rects)
    }
}

/// Which stop an arbiter decision latches. While the confirm pill waits for
/// the person, and for a moment after it closes, reaching for it, clicking
/// "Do it" and moving away are the answer, not a takeover, so `user_input`
/// latches nothing then; Esc twice still stops.
public enum StopGate {
    public static func latch(_ decision: InputArbiter.Decision, takeoverSuspended: Bool) -> StopState? {
        switch decision {
        case .escape: return .escape
        case .userInput: return takeoverSuspended ? nil : .userInput
        case .ignore: return nil
        }
    }
}

/// When takeover is suspended around a confirm: while the pill is open, and
/// for `grace` seconds after it closes or until the next /act starts,
/// whichever comes first. Opening a pill never touches a stop already
/// latched: a takeover before the confirm still stops the run.
public struct ConfirmGrace: Sendable {
    public static let grace = 1.5
    public private(set) var open = false
    public private(set) var closedAt: Double?

    public init() {}

    public mutating func set(open isOpen: Bool, now: Double) {
        if open && !isOpen { closedAt = now }
        if isOpen { closedAt = nil }
        open = isOpen
    }

    /// The next batch starts: the moment after the confirm is over.
    public mutating func actStarted() { closedAt = nil }

    public func suspended(now: Double) -> Bool {
        if open { return true }
        guard let closedAt else { return false }
        return now - closedAt >= 0 && now - closedAt < Self.grace
    }
}

/// When a password-field scan of one app must be done again: its windows or
/// its focus changed since the last scan, or the screen changed over one of
/// its windows. Pure, so the cache rule is testable.
public enum ScanCache {
    public struct Key: Equatable, Sendable {
        public var windows: [[Double]]
        public var focus: Int
        public init(windows: [[Double]], focus: Int) {
            self.windows = windows
            self.focus = focus
        }
    }

    /// `changed`: the frame's changed region in global points (x, y, w, h), or nil when unknown.
    public static func stale(_ cached: Key?, now: Key, changed: [Double]?) -> Bool {
        guard let cached, cached == now else { return true }
        guard let c = changed, c.count == 4 else { return false }
        return now.windows.contains { w in
            w.count == 4 && w[0] < c[0] + c[2] && c[0] < w[0] + w[2] && w[1] < c[1] + c[3] && c[1] < w[1] + w[3]
        }
    }

    /// What a scan that could not finish means for one app: the frontmost app
    /// holds the frame; a background app whose focus isn't a password field
    /// counts as showing none.
    public static func settle(_ scan: MaskScan, frontmost: Bool, secureFocus: Bool) -> MaskScan {
        switch scan {
        case .complete: return scan
        case .incomplete, .failed: return frontmost || secureFocus ? scan : .complete([])
        }
    }
}

/// System processes whose windows never hold a password field: the Dock, the
/// menu bar and its extras, Control Centre, Notification Centre, Stage Manager.
public let maskScanSkips: Set<String> = [
    "com.apple.dock", "com.apple.systemuiserver", "com.apple.controlcenter",
    "com.apple.notificationcenterui", "com.apple.WindowManager",
]
