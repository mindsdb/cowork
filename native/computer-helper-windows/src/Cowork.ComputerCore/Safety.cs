// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

public static class Tag
{
    /// <summary>Every input event the helper posts carries this in dwExtraInfo ("COWK").</summary>
    public const long CoworkEventTag = 0x434F_574B;
}

/// <summary>Esc twice within `window` seconds stops everything.</summary>
public sealed class KillSwitch(double window = 1.0)
{
    public double Window { get; } = window;
    public double? LastEscape { get; private set; }

    /// <summary>Feeds an Esc key-down at `t` (seconds). True when this one triggers the stop.</summary>
    public bool OnEscape(double t)
    {
        if (LastEscape is { } last && t - last >= 0 && t - last <= Window)
        {
            LastEscape = null;
            return true;
        }
        LastEscape = t;
        return false;
    }

    public void Reset() => LastEscape = null;
}

/// <summary>What the input watch saw, reduced to what the arbiter needs.</summary>
public sealed record ObservedInput(ObservedInput.InputKind Kind, double Time, ushort? KeyCode = null, long UserData = 0, ulong? Flags = null)
{
    public enum InputKind { KeyDown, KeyUp, FlagsChanged, MouseDown, MouseUp, MouseMove, MouseDrag, Scroll }
    public bool IsOurs => UserData == Tag.CoworkEventTag;
}

/// <summary>
/// What the person's input means for a running task (the contract's stop rules).
/// Our own events are ignored. Esc twice within 1 s while busy: escape. While
/// busy, a key down, a mouse down, a scroll, a changed modifier state, or 3
/// mouse moves within 0.25 s: user input.
/// </summary>
public sealed class InputArbiter
{
    public enum Decision { Ignore, UserInput, Escape }

    public KillSwitch KillSwitch { get; } = new();
    public int MoveThreshold { get; set; } = 3;
    public double MoveWindow { get; set; } = 0.25;
    List<double> moves = [];
    public ulong LastFlags { get; private set; }

    public Decision Observe(ObservedInput e, bool busy)
    {
        if (e.IsOurs) return Decision.Ignore;
        if (e.Kind == ObservedInput.InputKind.FlagsChanged && e.Flags is { } f)
        {
            var unchanged = f == LastFlags;
            LastFlags = f;
            if (unchanged) return Decision.Ignore;
        }
        if (e.Kind == ObservedInput.InputKind.KeyDown && e.KeyCode == Keys.EscapeVk)
        {
            var twice = KillSwitch.OnEscape(e.Time);
            if (!busy) return Decision.Ignore;
            return twice ? Decision.Escape : Decision.UserInput;
        }
        if (!busy) return Decision.Ignore;
        switch (e.Kind)
        {
            case ObservedInput.InputKind.KeyDown:
            case ObservedInput.InputKind.MouseDown:
            case ObservedInput.InputKind.Scroll:
            case ObservedInput.InputKind.MouseDrag:
            case ObservedInput.InputKind.FlagsChanged:
                return Decision.UserInput;
            case ObservedInput.InputKind.MouseMove:
                moves = moves.Where(t => e.Time - t <= MoveWindow).Append(e.Time).ToList();
                return moves.Count >= MoveThreshold ? Decision.UserInput : Decision.Ignore;
            default:
                return Decision.Ignore;
        }
    }
}

/// <summary>The stop state the contract describes: set by Esc twice, a takeover or /stop.</summary>
public enum StopState { Escape, UserInput, StopRequest }

public static class StopStates
{
    public static string Raw(this StopState s) => s switch
    {
        StopState.Escape => "escape",
        StopState.UserInput => "user_input",
        _ => "stop_request",
    };
}

/// <summary>The pending stop, kept until an observe takes it. Esc twice wins over a takeover or a /stop that came first.</summary>
public sealed class StopLatch
{
    public StopState? Pending { get; private set; }

    /// <summary>Records a stop. Returns true when there was none pending.</summary>
    public bool Set(StopState s)
    {
        var fresh = Pending is null;
        if (Pending is null || s == StopState.Escape) Pending = s;
        return fresh;
    }

    /// <summary>The pending stop, cleared.</summary>
    public StopState? Take()
    {
        var p = Pending;
        Pending = null;
        return p;
    }
}

/// <summary>Whether a frame may go out, from the password-field scans of every window shown in it.</summary>
public abstract record MaskScan
{
    public sealed record Complete(IReadOnlyList<double[]> Rects) : MaskScan;
    public sealed record Incomplete : MaskScan;
    public sealed record Failed : MaskScan;
}

public abstract record MaskDecision
{
    public sealed record Mask(IReadOnlyList<double[]> Rects) : MaskDecision;
    public sealed record Hold(string Reason) : MaskDecision;

    public static MaskDecision Combine(IEnumerable<MaskScan> scans)
    {
        var rects = new List<double[]>();
        foreach (var scan in scans)
        {
            switch (scan)
            {
                case MaskScan.Complete c: rects.AddRange(c.Rects); break;
                case MaskScan.Incomplete: return new Hold("mask_scan_incomplete");
                default: return new Hold("ax_read_failed");
            }
        }
        return new Mask(rects);
    }
}

/// <summary>Which stop an arbiter decision latches: user input latches nothing while a confirm is answered.</summary>
public static class StopGate
{
    public static StopState? Latch(InputArbiter.Decision d, bool takeoverSuspended) => d switch
    {
        InputArbiter.Decision.Escape => StopState.Escape,
        InputArbiter.Decision.UserInput => takeoverSuspended ? null : StopState.UserInput,
        _ => null,
    };
}

/// <summary>Takeover is suspended while the confirm pill is open and for 1.5 s after it closes, or until the next act.</summary>
public sealed class ConfirmGrace
{
    public const double Grace = 1.5;
    public bool Open { get; private set; }
    public double? ClosedAt { get; private set; }

    public void Set(bool open, double now)
    {
        if (Open && !open) ClosedAt = now;
        if (open) ClosedAt = null;
        Open = open;
    }

    public void ActStarted() => ClosedAt = null;

    public bool Suspended(double now)
    {
        if (Open) return true;
        if (ClosedAt is not { } c) return false;
        return now - c >= 0 && now - c < Grace;
    }
}

/// <summary>What a scan that could not finish means for one window's app: the frontmost holds the frame.</summary>
public static class ScanCache
{
    public static MaskScan Settle(MaskScan scan, bool frontmost, bool secureFocus) =>
        scan is MaskScan.Complete || frontmost || secureFocus ? scan : new MaskScan.Complete([]);
}
