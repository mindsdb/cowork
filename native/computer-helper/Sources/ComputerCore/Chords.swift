// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// The contract's hard client-side refusals: chords that lock the Mac, log
/// out, or force-quit, and typing while cmd or ctrl is held. Applied even
/// when anton asks for them.
public enum ChordRefusal {
    public static let refused: [Set<String>] = [
        ["ctrl", "cmd", "q"], ["cmd", "shift", "q"], ["cmd", "alt", "shift", "q"],
        ["cmd", "alt", "escape"], ["cmd", "alt", "shift", "escape"],
        ["cmd", "ctrl", "power"], ["ctrl", "alt", "cmd", "eject"],
    ]

    /// The chord as compared: names normalized; an unknown name is kept lowercased.
    public static func chordKeys(_ keys: [String]) -> Set<String> {
        Set(keys.map { Keys.normalize($0) ?? $0.lowercased() })
    }

    public static func isRefused(_ keys: [String]) -> Bool { refused.contains(chordKeys(keys)) }

    /// Text typed while cmd or ctrl is held would run shortcuts.
    public static func typingRefused(held: [String]) -> Bool {
        !chordKeys(held).isDisjoint(with: ["cmd", "ctrl"])
    }
}
