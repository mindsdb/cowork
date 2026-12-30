// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// The contract's hard client-side refusals: chords that lock the Mac, log
/// out, or force-quit, and typing while cmd or ctrl is held. Applied even
/// when anton asks for them.
///
/// A chord is its modifiers plus one main key. A press is refused when any of
/// its main keys is a refused chord's key and its modifiers include all of
/// that chord's modifiers: an extra key or modifier (`cmd+alt+shift+q+a`,
/// `fn+ctrl+cmd+q`) still sends the refused keystroke, so it is refused too.
/// `fn` is ignored.
public enum ChordRefusal {
    public struct Chord: Sendable {
        public let modifiers: Set<String>
        public let key: String
    }

    public static let refused: [Chord] = [
        Chord(modifiers: ["ctrl", "cmd"], key: "q"),
        Chord(modifiers: ["cmd", "shift"], key: "q"),
        Chord(modifiers: ["cmd", "alt", "shift"], key: "q"),
        Chord(modifiers: ["cmd", "alt"], key: "escape"),
        Chord(modifiers: ["cmd", "alt", "shift"], key: "escape"),
        Chord(modifiers: ["cmd", "ctrl"], key: "power"),
        Chord(modifiers: ["ctrl", "alt", "cmd"], key: "eject"),
    ]

    /// Names normalized; an unknown name is kept lowercased.
    public static func chordKeys(_ keys: [String]) -> Set<String> {
        Set(keys.map { Keys.normalize($0) ?? $0.lowercased() })
    }

    public static func isRefused(_ keys: [String]) -> Bool {
        let all = chordKeys(keys).subtracting(["fn"])
        let modifiers = all.filter(Keys.isModifier)
        let mains = all.subtracting(modifiers)
        return refused.contains { chord in mains.contains(chord.key) && chord.modifiers.isSubset(of: modifiers) }
    }

    /// Text typed while cmd or ctrl is held would run shortcuts.
    public static func typingRefused(held: [String]) -> Bool {
        !chordKeys(held).isDisjoint(with: ["cmd", "ctrl"])
    }
}
