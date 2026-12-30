// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import Foundation

/// Key names -> macOS virtual key codes (ANSI positions) and modifier flags.
/// Character keys are resolved through the user's layout at post time
/// (KeyboardLayout); these codes are the fallback.
public enum Keys {
    public static let codes: [String: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32,
        "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
        "=": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42, ",": 43, "/": 44,
        ".": 47, "`": 50,
        "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53,
        "forwarddelete": 117, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
        "left": 123, "right": 124, "down": 125, "up": 126, "help": 114,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
        "f9": 101, "f10": 109, "f11": 103, "f12": 111,
        "cmd": 55, "shift": 56, "alt": 58, "ctrl": 59, "fn": 63,
    ]

    /// Names that are understood only so a refused chord can be named; no key is posted for them.
    public static let unpostable: Set<String> = ["power", "eject"]

    public static let aliases: [String: String] = [
        "command": "cmd", "meta": "cmd", "super": "cmd", "⌘": "cmd",
        "option": "alt", "opt": "alt", "⌥": "alt",
        "control": "ctrl", "ctl": "ctrl", "⌃": "ctrl",
        "⇧": "shift",
        "enter": "return", "↩": "return",
        "esc": "escape",
        "backspace": "delete", "del": "forwarddelete",
        "pgup": "pageup", "pgdn": "pagedown",
        "arrowleft": "left", "arrowright": "right", "arrowup": "up", "arrowdown": "down",
        "spacebar": "space", "minus": "-", "equal": "=", "comma": ",", "period": ".", "slash": "/",
    ]

    /// CGEventFlags raw values.
    public static let modifierFlags: [String: UInt64] = [
        "shift": 0x0002_0000, "ctrl": 0x0004_0000, "alt": 0x0008_0000, "cmd": 0x0010_0000, "fn": 0x0080_0000,
    ]

    public static func isModifier(_ key: String) -> Bool { modifierFlags[key] != nil }

    public static let escapeKeyCode: UInt16 = 53

    /// Canonical name, or nil when unknown.
    public static func normalize(_ name: String) -> String? {
        let k = name.trimmingCharacters(in: .whitespaces).lowercased()
        if k.isEmpty { return nil }
        if codes[k] != nil || unpostable.contains(k) { return k }
        let a = aliases[k] ?? k
        return codes[a] != nil || unpostable.contains(a) ? a : nil
    }

    public static func flags<S: Sequence>(for keys: S) -> UInt64 where S.Element == String {
        keys.reduce(0) { $0 | (modifierFlags[$1] ?? 0) }
    }
}
