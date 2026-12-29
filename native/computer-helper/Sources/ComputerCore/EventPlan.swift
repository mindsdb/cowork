// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// One OS input event. A pure value, so tests see exactly the plan the
/// poster gets.
public struct OSEvent: Equatable, Sendable {
    public enum Kind: String, Sendable { case mouseMove, mouseDown, mouseUp, mouseDrag, keyDown, keyUp, scroll, unicode, sleep }

    public var kind: Kind
    public var x: Double?
    public var y: Double?
    public var button: MouseButton = .left
    public var clickState: Int = 1
    public var key: String?
    public var flags: UInt64 = 0
    public var text: String?
    public var dx: Int = 0
    public var dy: Int = 0
    public var ms: Int = 0

    public init(_ kind: Kind, x: Double? = nil, y: Double? = nil, button: MouseButton = .left, clickState: Int = 1,
                key: String? = nil, flags: UInt64 = 0, text: String? = nil, dx: Int = 0, dy: Int = 0, ms: Int = 0) {
        self.kind = kind
        self.x = x
        self.y = y
        self.button = button
        self.clickState = clickState
        self.key = key
        self.flags = flags
        self.text = text
        self.dx = dx
        self.dy = dy
        self.ms = ms
    }
}

public enum EventPlanner {
    public static let scrollPxPerLine = 40
    /// How long the pointer rests where it moved before a press or a scroll, and how long a press is held.
    public static let pointerSettleMs = 80
    public static let pressHoldMs = 25
    /// CGEventKeyboardSetUnicodeString takes up to 20 UTF-16 units.
    public static let typeChunk = 20
    public static let dragSteps = 8

    /// Scroll lines for a pixel delta: -round(d/40), at least ±1 when d != 0.
    public static func lines(_ d: Int) -> Int {
        guard d != 0 else { return 0 }
        let l = -Int((Double(d) / Double(scrollPxPerLine)).rounded())
        return l != 0 ? l : (d > 0 ? -1 : 1)
    }

    /// `text` in chunks of at most 20 UTF-16 units; a character is never split.
    public static func chunks(_ text: String) -> [String] {
        var out: [String] = []
        var chunk = ""
        var units = 0
        for ch in text {
            let u = ch.utf16.count
            if units + u > typeChunk, !chunk.isEmpty {
                out.append(chunk)
                chunk = ""
                units = 0
            }
            chunk.append(ch)
            units += u
        }
        if !chunk.isEmpty { out.append(chunk) }
        return out
    }

    /// The OS events for one pointer or keyboard command, in global points.
    /// Commands done another way (wait, open, element commands) plan nothing.
    public static func plan(_ cmd: Command) -> [OSEvent] {
        switch cmd {
        case .move(let x, let y):
            return [OSEvent(.mouseMove, x: x, y: y)]
        case .click(let x, let y, let button, let count):
            // The pointer arrives and the app sees it there before the press, and the press is held a moment:
            // a browser took a middle click posted all at once as nothing (live eval: no tab opened).
            var evs = [OSEvent(.mouseMove, x: x, y: y), OSEvent(.sleep, ms: pointerSettleMs)]
            for n in 1...max(1, count) {
                evs.append(OSEvent(.mouseDown, x: x, y: y, button: button, clickState: n))
                evs.append(OSEvent(.sleep, ms: pressHoldMs))
                evs.append(OSEvent(.mouseUp, x: x, y: y, button: button, clickState: n))
            }
            return evs
        case .drag(let ax, let ay, let bx, let by):
            var evs = [OSEvent(.mouseMove, x: ax, y: ay), OSEvent(.mouseDown, x: ax, y: ay), OSEvent(.sleep, ms: 50)]
            for i in 1...dragSteps {
                let t = Double(i) / Double(dragSteps)
                evs.append(OSEvent(.mouseDrag, x: ax + (bx - ax) * t, y: ay + (by - ay) * t))
                evs.append(OSEvent(.sleep, ms: 12))
            }
            evs.append(OSEvent(.mouseUp, x: bx, y: by))
            return evs
        case .scroll(let x, let y, let dx, let dy):
            return [OSEvent(.mouseMove, x: x, y: y), OSEvent(.sleep, ms: pointerSettleMs), OSEvent(.scroll, x: x, y: y, dx: lines(dx), dy: lines(dy))]
        case .type(let text):
            return chunks(text).map { OSEvent(.unicode, text: $0) }
        case .press(let keys):
            let mods = keys.filter(Keys.isModifier)
            let mains = keys.filter { !Keys.isModifier($0) }
            let all = Keys.flags(for: mods)
            var evs: [OSEvent] = []
            var acc: UInt64 = 0
            for m in mods {
                acc |= Keys.flags(for: [m])
                evs.append(OSEvent(.keyDown, key: m, flags: acc))
            }
            for k in mains {
                evs.append(OSEvent(.keyDown, key: k, flags: all))
                evs.append(OSEvent(.keyUp, key: k, flags: all))
            }
            for m in mods.reversed() {
                acc &= ~Keys.flags(for: [m])
                evs.append(OSEvent(.keyUp, key: m, flags: acc))
            }
            return evs
        case .wait, .open, .elPress, .elFocus, .elType, .elSet:
            return []
        }
    }
}

/// Keys and the mouse button the helper is holding down mid-command, so a
/// stop can release them.
public struct HeldInput: Equatable, Sendable {
    public private(set) var keys: [String] = []
    public private(set) var button: MouseButton?
    public var at: (x: Double, y: Double)?

    public init() {}

    public static func == (a: HeldInput, b: HeldInput) -> Bool { a.keys == b.keys && a.button == b.button }

    public var isEmpty: Bool { keys.isEmpty && button == nil }

    /// Tracks one posted event.
    public mutating func note(_ e: OSEvent) {
        switch e.kind {
        case .keyDown: if let k = e.key, !keys.contains(k) { keys.append(k) }
        case .keyUp: if let k = e.key { keys.removeAll { $0 == k } }
        case .mouseDown:
            button = e.button
            if let x = e.x, let y = e.y { at = (x, y) }
        case .mouseUp: button = nil
        default: break
        }
    }

    /// Events that let everything go: the button first, then keys in reverse order.
    public mutating func releaseAll() -> [OSEvent] {
        var evs: [OSEvent] = []
        if let b = button {
            evs.append(OSEvent(.mouseUp, x: at?.x, y: at?.y, button: b))
            button = nil
        }
        while let k = keys.popLast() { evs.append(OSEvent(.keyUp, key: k, flags: Keys.flags(for: keys.filter(Keys.isModifier)))) }
        at = nil
        return evs
    }
}
