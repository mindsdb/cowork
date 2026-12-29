// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import ApplicationServices
import Carbon
import ComputerCore
import Foundation

struct KeyStroke: Equatable {
    let code: UInt16
    let flags: UInt64
}

/// Characters -> key codes for the user's current layout (on AZERTY, code 0
/// is "q", so `press cmd+a` must not send code 0 blindly). TIS calls run on
/// the main thread only; the table is read under a lock from any thread.
final class KeyboardLayout: @unchecked Sendable {
    static let shared = KeyboardLayout()
    private var cache: [String: KeyStroke] = [:]
    private let lock = NSLock()

    /// Call on the main thread at launch and when the input source changes.
    func refresh() {
        dispatchPrecondition(condition: .onQueue(.main))
        var next: [String: KeyStroke] = [:]
        for source in [TISCopyCurrentKeyboardLayoutInputSource(), TISCopyCurrentASCIICapableKeyboardLayoutInputSource()] {
            guard let src = source?.takeRetainedValue() else { continue }
            for (k, v) in Self.table(for: src) where next[k] == nil { next[k] = v }
        }
        lock.lock()
        cache = next
        lock.unlock()
    }

    func resolve(_ key: String) -> KeyStroke? {
        if key.count == 1 {
            lock.lock()
            let s = cache[key.lowercased()]
            lock.unlock()
            if let s { return s }
        }
        return Keys.codes[key].map { KeyStroke(code: $0, flags: 0) }
    }

    static func table(for source: TISInputSource) -> [String: KeyStroke] {
        guard let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return [:] }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
        let kbdType = UInt32(LMGetKbdType())
        let shiftMod = UInt32((shiftKey >> 8) & 0xff)
        return data.withUnsafeBytes { (buf: UnsafeRawBufferPointer) -> [String: KeyStroke] in
            guard let layout = buf.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return [:] }
            var out: [String: KeyStroke] = [:]
            for (mod, flags) in [(UInt32(0), UInt64(0)), (shiftMod, Keys.modifierFlags["shift"]!)] {
                for code in UInt16(0)...UInt16(50) {
                    var dead: UInt32 = 0
                    var chars = [UniChar](repeating: 0, count: 4)
                    var len = 0
                    let err = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), mod, kbdType,
                                             OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, chars.count, &len, &chars)
                    guard err == noErr, len == 1 else { continue }
                    let s = String(utf16CodeUnits: chars, count: len).lowercased()
                    guard let u = s.unicodeScalars.first, u.value >= 0x20, out[s] == nil else { continue }
                    out[s] = KeyStroke(code: code, flags: flags)
                }
            }
            return out
        }
    }
}

enum PostError: Error { case createFailed(String) }

/// Builds CGEvents from a private event source, tagged with the COWK tag,
/// and posts them to the HID stream.
final class EventPoster {
    let source: CGEventSource?

    init() {
        source = CGEventSource(stateID: .privateState)
        source?.userData = coworkEventTag
        // Let our events through right after the person's own input.
        source?.localEventsSuppressionInterval = 0
    }

    private func tag(_ ev: CGEvent, _ flags: UInt64) {
        ev.setIntegerValueField(.eventSourceUserData, value: coworkEventTag)
        ev.flags = CGEventFlags(rawValue: flags)
    }

    private func currentPoint() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }

    func post(_ e: OSEvent) throws {
        let point = (e.x != nil && e.y != nil) ? CGPoint(x: e.x!, y: e.y!) : currentPoint()
        switch e.kind {
        case .sleep:
            if e.ms > 0 { usleep(useconds_t(e.ms) * 1000) }
        case .mouseMove, .mouseDown, .mouseUp, .mouseDrag:
            let (down, up, drag, cg): (CGEventType, CGEventType, CGEventType, CGMouseButton) = {
                switch e.button {
                case .left: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged, .left)
                case .right: return (.rightMouseDown, .rightMouseUp, .rightMouseDragged, .right)
                case .middle: return (.otherMouseDown, .otherMouseUp, .otherMouseDragged, .center)
                }
            }()
            let type: CGEventType = e.kind == .mouseMove ? .mouseMoved : e.kind == .mouseDown ? down : e.kind == .mouseUp ? up : drag
            guard let ev = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: cg) else {
                throw PostError.createFailed(e.kind.rawValue)
            }
            if e.kind == .mouseDown || e.kind == .mouseUp { ev.setIntegerValueField(.mouseEventClickState, value: Int64(e.clickState)) }
            tag(ev, e.flags)
            ev.post(tap: .cghidEventTap)
        case .keyDown, .keyUp:
            guard let key = e.key, let stroke = KeyboardLayout.shared.resolve(key),
                  let ev = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(stroke.code), keyDown: e.kind == .keyDown)
            else { throw PostError.createFailed(e.kind.rawValue) }
            tag(ev, e.flags | stroke.flags)
            ev.post(tap: .cghidEventTap)
        case .unicode:
            let units = Array((e.text ?? "").utf16)
            for down in [true, false] {
                guard let ev = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down) else { throw PostError.createFailed("unicode") }
                units.withUnsafeBufferPointer { ev.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
                tag(ev, e.flags)
                ev.post(tap: .cghidEventTap)
            }
            usleep(8_000)
        case .scroll:
            guard let ev = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2,
                                   wheel1: Int32(e.dy), wheel2: Int32(e.dx), wheel3: 0) else { throw PostError.createFailed("scroll") }
            ev.location = point
            tag(ev, e.flags)
            ev.post(tap: .cghidEventTap)
        }
    }
}
