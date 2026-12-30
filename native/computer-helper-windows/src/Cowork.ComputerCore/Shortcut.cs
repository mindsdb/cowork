namespace Cowork.ComputerCore;

/// <summary>
/// The hold-to-talk shortcut (`computer.talkShortcut`; Windows' default is
/// ctrl+alt+space, as Ctrl+Space switches input languages here): one
/// non-modifier key plus at least one modifier, registered with RegisterHotKey.
/// </summary>
public sealed record Shortcut
{
    public const string Fallback = "ctrl+alt+space";

    public string Key { get; }
    public ushort Vk { get; }
    public IReadOnlySet<string> Modifiers { get; }

    Shortcut(string key, IReadOnlySet<string> modifiers)
    {
        Key = key;
        Modifiers = modifiers;
        Vk = Keys.Vk[key];
    }

    public static Shortcut? Parse(string combo)
    {
        var parts = combo.ToLowerInvariant().Replace(" ", "").Split('+');
        var mods = new HashSet<string>();
        string? main = null;
        foreach (var p in parts)
        {
            var k = Keys.Normalize(p);
            if (k is null || !Keys.Vk.ContainsKey(k)) return null;
            if (Keys.IsModifier(k))
            {
                if (k == "fn") return null;
                mods.Add(Keys.OnWindows(k));
            }
            else
            {
                if (main is not null) return null;
                main = k;
            }
        }
        if (main is null || mods.Count == 0) return null;
        return new Shortcut(main, mods);
    }

    public const uint ModAlt = 0x0001, ModControl = 0x0002, ModShift = 0x0004, ModWin = 0x0008, ModNoRepeat = 0x4000;

    /// <summary>RegisterHotKey's fsModifiers (MOD_NOREPEAT included, so holding it doesn't repeat).</summary>
    public uint HotkeyModifiers
    {
        get
        {
            uint m = ModNoRepeat;
            if (Modifiers.Contains("ctrl")) m |= ModControl;
            if (Modifiers.Contains("shift")) m |= ModShift;
            if (Modifiers.Contains("alt")) m |= ModAlt;
            return m;
        }
    }

    /// <summary>The virtual keys that must all stay down while the talk key is held.</summary>
    public IReadOnlyList<ushort> HeldVks
    {
        get
        {
            var vks = new List<ushort> { Vk };
            // Generic modifier codes: either side counts.
            if (Modifiers.Contains("ctrl")) vks.Add(0x11);
            if (Modifiers.Contains("shift")) vks.Add(0x10);
            if (Modifiers.Contains("alt")) vks.Add(0x12);
            return vks;
        }
    }
}

/// <summary>
/// Hold-to-talk after the hotkey fired: down at WM_HOTKEY, up as soon as the
/// key or one of its modifiers is no longer held (polled).
/// </summary>
public sealed class TalkTracker
{
    public enum Edge { Down, Up }
    public bool Held { get; private set; }

    public Edge? HotkeyPressed()
    {
        if (Held) return null;
        Held = true;
        return Edge.Down;
    }

    /// <summary>Feeds one poll: whether every key of the shortcut is still down.</summary>
    public Edge? Poll(bool allDown)
    {
        if (!Held || allDown) return null;
        Held = false;
        return Edge.Up;
    }
}
