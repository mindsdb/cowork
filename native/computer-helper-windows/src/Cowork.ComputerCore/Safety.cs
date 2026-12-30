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
/// Our own events are ignored. Esc twice within 1 s while busy or armed (a voice call is live, or voice work is
/// pending: main says so): escape; the pair counts when either Esc came while busy or armed. While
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
    bool firstCounted;

    public Decision Observe(ObservedInput e, bool busy, bool armed = false)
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
            var live = busy || armed;
            if (KillSwitch.OnEscape(e.Time))
            {
                var counted = live || firstCounted;
                firstCounted = false;
                return counted ? Decision.Escape : Decision.Ignore;
            }
            firstCounted = live;
            return busy ? Decision.UserInput : Decision.Ignore;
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

    /// <summary>Records a stop. Returns true when it is news: none was pending, or Esc twice takes over a takeover
    /// or a /stop (the first Esc of a pair is a takeover while busy; the pair must still be heard).</summary>
    public bool Set(StopState s)
    {
        var news = Pending is null || (s == StopState.Escape && Pending != StopState.Escape);
        if (Pending is null || s == StopState.Escape) Pending = s;
        return news;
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
    /// <summary>The window's app runs as administrator: UIPI keeps a helper that isn't from reading it.</summary>
    public sealed record Elevated : MaskScan;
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
                case MaskScan.Elevated: return new Hold("elevated");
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

/// <summary>The focused element, as the frame check reads it first (the Swift helper's focused-field read).</summary>
public abstract record FocusRead
{
    /// <summary>No focused element, not a password field, or it couldn't be read (the window scans decide).</summary>
    public sealed record Plain : FocusRead;
    /// <summary>A focused password field of `Pid`, at `Rect` (x, y, w, h), or null when it has no bounds.</summary>
    public sealed record Secure(int Pid, double[]? Rect) : FocusRead;
}

/// <summary>One window's scan in a frame check: its app, its scan, whether it is in front.</summary>
public sealed record WindowScan(int Pid, MaskScan Scan, bool Frontmost);

/// <summary>
/// The frame check's decision, from the focused element and every window's scan:
/// a focused password field with no bounds holds the frame (password_field_unbounded);
/// one with bounds is blacked out, and its app's scan must finish even in the background
/// (secureFocus); a window scan that didn't finish holds the frame when its window is in
/// front; a scan budget that ran out before every window was scanned holds it too.
/// </summary>
public static class FrameCheck
{
    public static MaskDecision Decide(FocusRead focus, IEnumerable<WindowScan> windows, bool budgetSpent)
    {
        if (focus is FocusRead.Secure { Rect: null }) return new MaskDecision.Hold("password_field_unbounded");
        var securePid = focus is FocusRead.Secure s ? s.Pid : (int?)null;
        var settled = windows.Select(w => ScanCache.Settle(w.Scan, w.Frontmost, w.Pid == securePid)).ToList();
        var combined = MaskDecision.Combine(settled);
        if (combined is MaskDecision.Hold) return combined;
        if (budgetSpent) return new MaskDecision.Hold("mask_scan_incomplete");
        var rects = ((MaskDecision.Mask)combined).Rects.ToList();
        if (focus is FocusRead.Secure { Rect: { } r }) rects.Add(r);
        return new MaskDecision.Mask(rects);
    }
}
