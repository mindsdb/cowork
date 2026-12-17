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
/// - Esc twice within 1 s while busy: `.escape`. While idle nothing runs, so
///   nothing is stopped and no stop is left pending for the next task.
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

    public init() {}

    public mutating func observe(_ e: ObservedInput, busy: Bool) -> Decision {
        if e.isOurs { return .ignore }
        if e.kind == .flagsChanged, let f = e.flags {
            let unchanged = f == lastFlags
            lastFlags = f
            if unchanged { return .ignore }
        }
        if e.kind == .keyDown, e.keyCode == Keys.escapeKeyCode {
            let twice = killSwitch.onEscape(at: e.time)
            guard busy else { return .ignore }
            return twice ? .escape : .userInput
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

    /// Records a stop. Returns true when there was none pending.
    @discardableResult
    public mutating func set(_ s: StopState) -> Bool {
        let fresh = pending == nil
        if pending == nil || s == .escape { pending = s }
        return fresh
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
