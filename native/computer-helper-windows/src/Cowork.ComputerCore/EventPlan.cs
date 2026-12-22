// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

/// <summary>One OS input event. A pure value, so tests see exactly the plan the poster gets.</summary>
public sealed record OSEvent(
    OSEvent.EventKind Kind,
    double? X = null,
    double? Y = null,
    MouseButton Button = MouseButton.Left,
    int ClickState = 1,
    string? Key = null,
    ulong Flags = 0,
    string? Text = null,
    int Dx = 0,
    int Dy = 0,
    int Ms = 0)
{
    public enum EventKind { MouseMove, MouseDown, MouseUp, MouseDrag, KeyDown, KeyUp, Scroll, Unicode, Sleep }
}

public static class EventPlanner
{
    public const int ScrollPxPerLine = 40;
    /// <summary>Unicode text goes out in chunks of at most 20 UTF-16 units, as on the Mac.</summary>
    public const int TypeChunk = 20;
    public const int DragSteps = 8;
    /// <summary>One wheel line on Windows (WHEEL_DELTA).</summary>
    public const int WheelDelta = 120;

    /// <summary>Scroll lines for a pixel delta: -round(d/40), at least ±1 when d != 0.
    /// Positive lines scroll up (the wheel turned forward), as on the Mac.</summary>
    public static int Lines(int d)
    {
        if (d == 0) return 0;
        var l = -(int)Math.Round((double)d / ScrollPxPerLine, MidpointRounding.AwayFromZero);
        return l != 0 ? l : (d > 0 ? -1 : 1);
    }

    /// <summary>`text` in chunks of at most 20 UTF-16 units; a character is never split.</summary>
    public static List<string> Chunks(string text)
    {
        var output = new List<string>();
        var chunk = new System.Text.StringBuilder();
        var e = System.Globalization.StringInfo.GetTextElementEnumerator(text);
        while (e.MoveNext())
        {
            var ch = (string)e.Current;
            if (chunk.Length + ch.Length > TypeChunk && chunk.Length > 0)
            {
                output.Add(chunk.ToString());
                chunk.Clear();
            }
            chunk.Append(ch);
        }
        if (chunk.Length > 0) output.Add(chunk.ToString());
        return output;
    }

    /// <summary>The OS events for one pointer or keyboard command, in global coordinates.
    /// Commands done another way (wait, open, element commands) plan nothing.</summary>
    public static List<OSEvent> Plan(Command cmd)
    {
        var k = OSEvent.EventKind.MouseMove;
        switch (cmd)
        {
            case Command.Move m:
                return [new(k, m.X, m.Y)];
            case Command.Click c:
            {
                var evs = new List<OSEvent> { new(OSEvent.EventKind.MouseMove, c.X, c.Y) };
                for (var n = 1; n <= Math.Max(1, c.Count); n++)
                {
                    evs.Add(new(OSEvent.EventKind.MouseDown, c.X, c.Y, c.Button, n));
                    evs.Add(new(OSEvent.EventKind.MouseUp, c.X, c.Y, c.Button, n));
                }
                return evs;
            }
            case Command.Drag d:
            {
                var evs = new List<OSEvent>
                {
                    new(OSEvent.EventKind.MouseMove, d.X1, d.Y1),
                    new(OSEvent.EventKind.MouseDown, d.X1, d.Y1),
                    new(OSEvent.EventKind.Sleep, Ms: 50),
                };
                for (var i = 1; i <= DragSteps; i++)
                {
                    var t = (double)i / DragSteps;
                    evs.Add(new(OSEvent.EventKind.MouseDrag, d.X1 + (d.X2 - d.X1) * t, d.Y1 + (d.Y2 - d.Y1) * t));
                    evs.Add(new(OSEvent.EventKind.Sleep, Ms: 12));
                }
                evs.Add(new(OSEvent.EventKind.MouseUp, d.X2, d.Y2));
                return evs;
            }
            case Command.Scroll s:
                return [new(OSEvent.EventKind.MouseMove, s.X, s.Y), new(OSEvent.EventKind.Scroll, s.X, s.Y, Dx: Lines(s.Dx), Dy: Lines(s.Dy))];
            case Command.Type t:
                return Chunks(t.Text).Select(c => new OSEvent(OSEvent.EventKind.Unicode, Text: c)).ToList();
            case Command.Press p:
            {
                // As Windows presses them: cmd is ctrl, and fn is not a key here.
                var keys = Keys.OnWindows(p.Keys).Where(x => x != "fn").ToList();
                var mods = keys.Where(Keys.IsModifier).ToList();
                var mains = keys.Where(x => !Keys.IsModifier(x)).ToList();
                var all = Keys.Flags(mods);
                var evs = new List<OSEvent>();
                ulong acc = 0;
                foreach (var m in mods)
                {
                    acc |= Keys.Flags([m]);
                    evs.Add(new(OSEvent.EventKind.KeyDown, Key: m, Flags: acc));
                }
                foreach (var key in mains)
                {
                    evs.Add(new(OSEvent.EventKind.KeyDown, Key: key, Flags: all));
                    evs.Add(new(OSEvent.EventKind.KeyUp, Key: key, Flags: all));
                }
                for (var i = mods.Count - 1; i >= 0; i--)
                {
                    acc &= ~Keys.Flags([mods[i]]);
                    evs.Add(new(OSEvent.EventKind.KeyUp, Key: mods[i], Flags: acc));
                }
                return evs;
            }
            default:
                return [];
        }
    }

    /// <summary>A wheel event's mouseData: vertical lines as they are (positive is up on both
    /// systems); horizontal flipped, as Windows' positive tilt is to the right.</summary>
    public static (int Vertical, int Horizontal) WheelData(OSEvent e) => (e.Dy * WheelDelta, -e.Dx * WheelDelta);
}

/// <summary>Keys and the mouse button the helper is holding down mid-command, so a stop can release them.</summary>
public sealed class HeldInput
{
    readonly List<string> keys = [];
    public IReadOnlyList<string> Keys => keys;
    public MouseButton? Button { get; private set; }
    public (double X, double Y)? At { get; private set; }

    public bool IsEmpty => keys.Count == 0 && Button is null;

    /// <summary>Tracks one posted event.</summary>
    public void Note(OSEvent e)
    {
        switch (e.Kind)
        {
            case OSEvent.EventKind.KeyDown:
                if (e.Key is { } k && !keys.Contains(k)) keys.Add(k);
                break;
            case OSEvent.EventKind.KeyUp:
                if (e.Key is { } u) keys.RemoveAll(x => x == u);
                break;
            case OSEvent.EventKind.MouseDown:
                Button = e.Button;
                if (e.X is { } x && e.Y is { } y) At = (x, y);
                break;
            case OSEvent.EventKind.MouseUp:
                Button = null;
                break;
        }
    }

    /// <summary>Events that let everything go: the button first, then keys in reverse order.</summary>
    public List<OSEvent> ReleaseAll()
    {
        var evs = new List<OSEvent>();
        if (Button is { } b)
        {
            evs.Add(new(OSEvent.EventKind.MouseUp, At?.X, At?.Y, b));
            Button = null;
        }
        while (keys.Count > 0)
        {
            var k = keys[^1];
            keys.RemoveAt(keys.Count - 1);
            evs.Add(new(OSEvent.EventKind.KeyUp, Key: k, Flags: ComputerCore.Keys.Flags(keys.Where(ComputerCore.Keys.IsModifier))));
        }
        At = null;
        return evs;
    }
}
