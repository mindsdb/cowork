namespace Cowork.ComputerCore;

/// <summary>A rectangle in screen pixels, top-left origin.</summary>
public readonly record struct Box(double X, double Y, double Width, double Height);

/// <summary>
/// A window step by voice (contract v1.10, ENG-5836), as the Swift helper's WindowOp: where the window
/// goes, from where it is and the work area of its monitor. Pure: the helper reads and sets the window
/// (SetWindowPos, ShowWindow, UI Automation's WindowPattern); this decides the frame.
/// </summary>
public static class WindowOps
{
    public static readonly IReadOnlySet<string> Ops = new HashSet<string> { "move", "resize", "frame", "tile", "maximize", "minimize", "restore", "close", "raise" };

    /// <summary>The smallest a window is made: a step never shrinks one to nothing.</summary>
    public const double MinSide = 120;

    /// <summary>The frame for a geometry step (move, resize, frame, tile, maximize); null for the others or a bad ask.
    /// `side` for tile: left, right, top, bottom (halves), the four quarters (top_left…), or center, bigger, smaller
    /// (the window as it is, centred; a quarter bigger or a fifth smaller about its own centre), always kept on its monitor.</summary>
    public static Box? Frame(string op, Box current, Box work, double? x, double? y, double? width, double? height, string? side)
    {
        Box o;
        double hw = work.Width / 2, hh = work.Height / 2;
        switch (op)
        {
            case "move":
                if (x is not { } mx || y is not { } my) return null;
                o = new(mx, my, current.Width, current.Height);
                break;
            case "resize":
                if (width is not { } rw || height is not { } rh) return null;
                o = new(current.X, current.Y, rw, rh);
                break;
            case "frame":
                if (x is not { } fx || y is not { } fy || width is not { } fw || height is not { } fh) return null;
                o = new(fx, fy, fw, fh);
                break;
            case "maximize":
                o = work;
                break;
            case "tile":
                switch (side ?? "")
                {
                    case "left": o = new(work.X, work.Y, hw, work.Height); break;
                    case "right": o = new(work.X + hw, work.Y, hw, work.Height); break;
                    case "top": o = new(work.X, work.Y, work.Width, hh); break;
                    case "bottom": o = new(work.X, work.Y + hh, work.Width, hh); break;
                    case "top_left": o = new(work.X, work.Y, hw, hh); break;
                    case "top_right": o = new(work.X + hw, work.Y, hw, hh); break;
                    case "bottom_left": o = new(work.X, work.Y + hh, hw, hh); break;
                    case "bottom_right": o = new(work.X + hw, work.Y + hh, hw, hh); break;
                    case "center": case "bigger": case "smaller":
                    {
                        var scale = side == "bigger" ? 1.25 : side == "smaller" ? 0.8 : 1;
                        var sw = Math.Min(Math.Max(current.Width * scale, MinSide), work.Width);
                        var sh = Math.Min(Math.Max(current.Height * scale, MinSide), work.Height);
                        var cx = side == "center" ? work.X + work.Width / 2 : current.X + current.Width / 2;
                        var cy = side == "center" ? work.Y + work.Height / 2 : current.Y + current.Height / 2;
                        // Centred where it was (or on the monitor), then moved back onto the monitor where it would spill off.
                        o = new(Math.Min(Math.Max(cx - sw / 2, work.X), work.X + work.Width - sw), Math.Min(Math.Max(cy - sh / 2, work.Y), work.Y + work.Height - sh), sw, sh);
                        break;
                    }
                    default: return null;
                }
                break;
            default:
                return null;
        }
        if (!double.IsFinite(o.X) || !double.IsFinite(o.Y) || !double.IsFinite(o.Width) || !double.IsFinite(o.Height)) return null;
        // Never smaller than the floor, never bigger than the monitor's work area.
        var w = Math.Min(Math.Max(o.Width, MinSide), work.Width);
        var h = Math.Min(Math.Max(o.Height, MinSide), work.Height);
        return new(Math.Floor(o.X), Math.Floor(o.Y), Math.Ceiling(w), Math.Ceiling(h));
    }

    static string Clean(string s) => s.Split('\t')[0].Replace("&", "").Replace("…", "").Replace("...", "").Trim().ToLowerInvariant();

    /// <summary>The menu item a path names (["Format", "Word Wrap"]), matched by title without case, an
    /// accelerator's ampersand, a shortcut after a tab or a trailing ellipsis: the index at each level, or
    /// null where the path stops matching.</summary>
    public static int[]? MenuPathIndexes(IReadOnlyList<string> path, Func<int, IReadOnlyList<int>, IReadOnlyList<string>> titles)
    {
        var chosen = new List<int>();
        for (var level = 0; level < path.Count; level++)
        {
            var want = Clean(path[level]);
            if (want.Length == 0) return null;
            var names = titles(level, chosen);
            var i = -1;
            for (var k = 0; k < names.Count; k++) if (Clean(names[k]) == want) { i = k; break; }
            if (i < 0) return null;
            chosen.Add(i);
        }
        return chosen.Count == 0 ? null : chosen.ToArray();
    }
}
