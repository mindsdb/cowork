// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

/// <summary>
/// The contract's hard client-side refusals: chords that lock, log out or
/// force-quit, and typing while cmd or ctrl is held. Applied even when anton
/// asks for them. The Mac's list, as the contract names it, plus Windows' own
/// (Ctrl+Alt+Del, Ctrl+Shift+Esc, Win+L), checked on the keys as Windows
/// presses them (cmd as ctrl).
///
/// A press is refused when any of its main keys is a refused chord's key and
/// its modifiers include all of that chord's: an extra key or modifier still
/// sends the refused keystroke, so it is refused too. `fn` is ignored.
/// </summary>
public static class ChordRefusal
{
    public sealed record Chord(IReadOnlySet<string> Modifiers, string Key);

    static Chord C(string key, params string[] mods) => new(new HashSet<string>(mods), key);

    public static readonly IReadOnlyList<Chord> Refused =
    [
        C("q", "ctrl", "cmd"),
        C("q", "cmd", "shift"),
        C("q", "cmd", "alt", "shift"),
        C("escape", "cmd", "alt"),
        C("escape", "cmd", "alt", "shift"),
        C("power", "cmd", "ctrl"),
        C("eject", "ctrl", "alt", "cmd"),
    ];

    /// <summary>Windows' own, on the keys as pressed (cmd already ctrl): the security screen, Task Manager and the lock screen.</summary>
    public static readonly IReadOnlyList<Chord> RefusedOnWindows =
    [
        C("delete", "ctrl", "alt"),
        C("forwarddelete", "ctrl", "alt"),
        C("escape", "ctrl", "shift"),
        C("l", "win"),
    ];

    /// <summary>Names normalized; an unknown name is kept lowercased.</summary>
    public static HashSet<string> ChordKeys(IEnumerable<string> keys) =>
        keys.Select(k => Keys.Normalize(k) ?? k.ToLowerInvariant()).ToHashSet();

    static bool Matches(HashSet<string> all, IReadOnlyList<Chord> list)
    {
        all.Remove("fn");
        var modifiers = all.Where(Keys.IsModifier).ToHashSet();
        var mains = all.Where(k => !modifiers.Contains(k)).ToHashSet();
        return list.Any(c => mains.Contains(c.Key) && c.Modifiers.IsSubsetOf(modifiers));
    }

    public static bool IsRefused(IEnumerable<string> keys)
    {
        var named = ChordKeys(keys);
        if (Matches(new HashSet<string>(named), Refused)) return true;
        var pressed = Keys.OnWindows(named).ToHashSet();
        return Matches(pressed, RefusedOnWindows);
    }

    /// <summary>Text typed while cmd, ctrl or win is held would run shortcuts.</summary>
    public static bool TypingRefused(IEnumerable<string> held) => ChordKeys(held).Overlaps(["cmd", "ctrl", "win"]);
}
