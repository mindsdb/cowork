// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

/// <summary>
/// The contract's Windows key names and their virtual-key codes. The set is
/// the Mac's (the Swift helper's Keys) with Windows' meanings where they
/// differ, as anton sends them on win32 (contract v1.6):
/// - `delete` and `del` are the Delete key, `backspace` is Backspace (on a Mac
///   `delete` is Backspace and `forwarddelete` Delete; `forwarddelete` still
///   works here);
/// - `win` is the Windows key, a modifier;
/// - `cmd` is the Mac's Command key: here it presses Ctrl (Electron main maps
///   it too; the helper does it again, defensively);
/// - `fn` has no Windows key and is never posted.
/// Character keys are resolved through the person's layout at post time
/// (VkKeyScanW); these codes are the fallback.
/// </summary>
public static class Keys
{
    /// <summary>Every contract key name this helper understands, with its Windows virtual-key code.</summary>
    public static readonly IReadOnlyDictionary<string, ushort> Vk = Build();

    static Dictionary<string, ushort> Build()
    {
        var d = new Dictionary<string, ushort>();
        for (var c = 'a'; c <= 'z'; c++) d[c.ToString()] = (ushort)char.ToUpperInvariant(c);
        for (var c = '0'; c <= '9'; c++) d[c.ToString()] = c;
        d["="] = 0xBB; d["-"] = 0xBD; d["]"] = 0xDD; d["["] = 0xDB; d["'"] = 0xDE; d[";"] = 0xBA;
        d["\\"] = 0xDC; d[","] = 0xBC; d["/"] = 0xBF; d["."] = 0xBE; d["`"] = 0xC0;
        d["return"] = 0x0D; d["tab"] = 0x09; d["space"] = 0x20; d["backspace"] = 0x08; d["escape"] = 0x1B;
        d["delete"] = 0x2E; d["forwarddelete"] = 0x2E; d["home"] = 0x24; d["end"] = 0x23; d["pageup"] = 0x21; d["pagedown"] = 0x22;
        d["left"] = 0x25; d["right"] = 0x27; d["down"] = 0x28; d["up"] = 0x26; d["help"] = 0x2F;
        for (var i = 1; i <= 12; i++) d[$"f{i}"] = (ushort)(0x70 + i - 1);
        // Modifiers: the left-hand keys. cmd presses Ctrl on Windows.
        d["cmd"] = 0xA2; d["ctrl"] = 0xA2; d["shift"] = 0xA0; d["alt"] = 0xA4; d["win"] = 0x5B;
        d["fn"] = 0;
        return d;
    }

    /// <summary>Names that are understood only so a refused chord can be named; no key is posted for them.</summary>
    public static readonly IReadOnlySet<string> Unpostable = new HashSet<string> { "power", "eject" };

    public static readonly IReadOnlyDictionary<string, string> Aliases = new Dictionary<string, string>
    {
        ["command"] = "cmd", ["⌘"] = "cmd",
        ["windows"] = "win", ["meta"] = "win", ["super"] = "win", ["lwin"] = "win", ["⊞"] = "win",
        ["option"] = "alt", ["opt"] = "alt", ["⌥"] = "alt",
        ["control"] = "ctrl", ["ctl"] = "ctrl", ["⌃"] = "ctrl",
        ["⇧"] = "shift",
        ["enter"] = "return", ["↩"] = "return",
        ["esc"] = "escape",
        ["del"] = "delete", ["bksp"] = "backspace",
        ["pgup"] = "pageup", ["pgdn"] = "pagedown",
        ["arrowleft"] = "left", ["arrowright"] = "right", ["arrowup"] = "up", ["arrowdown"] = "down",
        ["spacebar"] = "space", ["minus"] = "-", ["equal"] = "=", ["comma"] = ",", ["period"] = ".", ["slash"] = "/",
    };

    /// <summary>Modifier bits, the same values as the Swift helper's (CGEventFlags), so plans compare alike;
    /// `win` takes a bit CGEventFlags leaves unused.</summary>
    public static readonly IReadOnlyDictionary<string, ulong> ModifierFlags = new Dictionary<string, ulong>
    {
        ["shift"] = 0x0002_0000, ["ctrl"] = 0x0004_0000, ["alt"] = 0x0008_0000, ["cmd"] = 0x0010_0000, ["fn"] = 0x0080_0000,
        ["win"] = 0x0100_0000,
    };

    public static bool IsModifier(string key) => ModifierFlags.ContainsKey(key);

    public const ushort EscapeVk = 0x1B;

    /// <summary>Canonical name, or null when unknown.</summary>
    public static string? Normalize(string name)
    {
        var k = name.Trim(' ').ToLowerInvariant();
        if (k.Length == 0) return null;
        if (Vk.ContainsKey(k) || Unpostable.Contains(k)) return k;
        var a = Aliases.TryGetValue(k, out var alias) ? alias : k;
        return Vk.ContainsKey(a) || Unpostable.Contains(a) ? a : null;
    }

    public static ulong Flags(IEnumerable<string> keys) =>
        keys.Aggregate(0UL, (acc, k) => acc | (ModifierFlags.TryGetValue(k, out var f) ? f : 0));

    /// <summary>A contract key as Windows presses it: cmd is Ctrl here.</summary>
    public static string OnWindows(string key) => key == "cmd" ? "ctrl" : key;

    /// <summary>Keys as Windows presses them: cmd becomes ctrl, and a key named twice is pressed once.</summary>
    public static IReadOnlyList<string> OnWindows(IEnumerable<string> keys) => keys.Select(OnWindows).Distinct().ToList();

    /// <summary>Keys that need KEYEVENTF_EXTENDEDKEY.</summary>
    public static bool IsExtended(ushort vk) => vk is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E or 0x2F or 0x5B or 0xA3 or 0xA5;
}
