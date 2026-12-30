import Foundation

/// The hold-to-talk shortcut (`computer.talkShortcut`, default ctrl+space):
/// one non-modifier key plus at least one modifier.
public struct Shortcut: Equatable, Sendable {
    public var keyCode: UInt16
    public var key: String
    public var modifiers: Set<String>

    public static let fallback = "ctrl+space"

    public init?(_ combo: String) {
        let parts = combo.lowercased().replacingOccurrences(of: " ", with: "").split(separator: "+").map(String.init)
        var mods = Set<String>()
        var main: String?
        for p in parts {
            guard let k = Keys.normalize(p), Keys.codes[k] != nil else { return nil }
            if Keys.isModifier(k) {
                guard k != "fn" else { return nil }
                mods.insert(k)
            } else {
                guard main == nil else { return nil }
                main = k
            }
        }
        guard let main, !mods.isEmpty else { return nil }
        self.key = main
        self.modifiers = mods
        self.keyCode = Keys.codes[main] ?? 0
    }

    /// Carbon RegisterEventHotKey modifier bits.
    public var carbonModifiers: UInt32 {
        var m: UInt32 = 0
        if modifiers.contains("cmd") { m |= 0x0100 }
        if modifiers.contains("shift") { m |= 0x0200 }
        if modifiers.contains("alt") { m |= 0x0800 }
        if modifiers.contains("ctrl") { m |= 0x1000 }
        return m
    }

    /// CGEventFlags bits of the modifiers.
    public var flags: UInt64 { Keys.flags(for: modifiers) }

    /// Whether a key event with these modifier flags is this shortcut's key.
    public func matches(keyCode code: UInt16, flags f: UInt64) -> Bool {
        let relevant = Keys.flags(for: ["cmd", "shift", "alt", "ctrl"])
        return code == keyCode && (f & relevant) == flags
    }
}

/// Hold-to-talk from raw key events, when the Carbon hotkey is unavailable:
/// down on the shortcut's key down with its modifiers, up on that key's up
/// or when a modifier is let go first.
public struct TalkTracker: Sendable {
    public enum Edge: Equatable, Sendable { case down, up }
    public var shortcut: Shortcut
    public private(set) var held = false

    public init(shortcut: Shortcut) { self.shortcut = shortcut }

    public mutating func keyDown(code: UInt16, flags: UInt64, isRepeat: Bool) -> Edge? {
        guard !held, !isRepeat, shortcut.matches(keyCode: code, flags: flags) else { return nil }
        held = true
        return .down
    }

    public mutating func keyUp(code: UInt16) -> Edge? {
        guard held, code == shortcut.keyCode else { return nil }
        held = false
        return .up
    }

    public mutating func flagsChanged(_ flags: UInt64) -> Edge? {
        guard held, (flags & shortcut.flags) != shortcut.flags else { return nil }
        held = false
        return .up
    }
}
