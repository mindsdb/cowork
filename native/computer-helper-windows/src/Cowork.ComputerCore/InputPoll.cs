namespace Cowork.ComputerCore;

/// <summary>
/// The stop controls without a hook. Low-level keyboard and mouse hooks are
/// what antivirus tools flag, so the helper polls instead, about every 20 ms:
/// the system's last-input tick (GetLastInputInfo), the pointer, the mouse
/// buttons, Esc and the modifiers (GetAsyncKeyState). This turns one poll into
/// the events the arbiter reads, the same rules as the Mac's listen-only tap.
///
/// GetLastInputInfo can't tell our own SendInput from the person's, so
/// anything within <see cref="OwnInputWindow"/> after the helper's last
/// injected event counts as ours and is ignored (Esc included). The talk key
/// held is not a takeover either.
/// </summary>
public sealed class InputPoll
{
    public const double OwnInputWindow = 0.15;

    public sealed record Sample(
        double Time,
        uint LastInputTick,
        int CursorX,
        int CursorY,
        bool LeftDown,
        bool RightDown,
        bool MiddleDown,
        bool EscDown,
        ulong Modifiers,
        double LastInjected,
        bool TalkHeld);

    Sample? prev;

    public static bool Ours(Sample s) => s.Time - s.LastInjected >= 0 && s.Time - s.LastInjected < OwnInputWindow;

    /// <summary>The events one poll saw since the last one.</summary>
    public List<ObservedInput> Feed(Sample s)
    {
        var output = new List<ObservedInput>();
        var p = prev;
        prev = s;
        if (p is null || Ours(s)) return output;
        var esc = s.EscDown && !p.EscDown;
        if (esc) output.Add(new(ObservedInput.InputKind.KeyDown, s.Time, Keys.EscapeVk));
        if ((s.LeftDown && !p.LeftDown) || (s.RightDown && !p.RightDown) || (s.MiddleDown && !p.MiddleDown))
            output.Add(new(ObservedInput.InputKind.MouseDown, s.Time));
        var flagsChanged = s.Modifiers != p.Modifiers && !s.TalkHeld && !p.TalkHeld;
        if (flagsChanged) output.Add(new(ObservedInput.InputKind.FlagsChanged, s.Time, Flags: s.Modifiers));
        if (s.LastInputTick != p.LastInputTick && !esc)
        {
            var moved = s.CursorX != p.CursorX || s.CursorY != p.CursorY;
            if (moved)
                output.Add(new(s.LeftDown || s.RightDown ? ObservedInput.InputKind.MouseDrag : ObservedInput.InputKind.MouseMove, s.Time));
            else if (output.Count == 0 && !s.TalkHeld && !p.TalkHeld)
                // A key or the wheel: GetLastInputInfo moved and nothing else did.
                output.Add(new(ObservedInput.InputKind.KeyDown, s.Time));
        }
        return output;
    }
}
