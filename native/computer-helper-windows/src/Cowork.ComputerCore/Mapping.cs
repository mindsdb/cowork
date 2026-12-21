// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

/// <summary>
/// A display in global coordinates. On Windows the helper is per-monitor DPI
/// aware (v2), so a "point" here is a physical pixel of the virtual screen:
/// x and y are the monitor's top-left on the virtual screen (negative left of
/// or above the primary), width_pt and height_pt its size in physical pixels,
/// and scale its DPI over 96 (informational: nothing multiplies by it).
/// </summary>
public sealed record DisplayGeometry(uint Id, double X, double Y, double WidthPt, double HeightPt, double Scale)
{
    public bool Contains(double gx, double gy) => gx >= X && gx < X + WidthPt && gy >= Y && gy < Y + HeightPt;

    public Dictionary<string, object?> GeometryJson() => new()
    {
        ["x"] = X, ["y"] = Y, ["width_pt"] = WidthPt, ["height_pt"] = HeightPt, ["scale"] = Scale,
    };
}

/// <summary>
/// Frame pixels to global coordinates and back. The contract's formula:
/// `gx = display.x + (cx + 0.5) * width_pt / frame.width`.
/// </summary>
public sealed record Mapping
{
    public int ShotW { get; }
    public int ShotH { get; }
    public DisplayGeometry Display { get; }

    public Mapping(int shotW, int shotH, DisplayGeometry display)
    {
        ShotW = Math.Max(1, shotW);
        ShotH = Math.Max(1, shotH);
        Display = display;
    }

    /// <summary>Size of a frame whose long edge is capped at <paramref name="maxEdge"/> pixels.
    /// On Windows the display is already in pixels: pass scale 1.</summary>
    public static (int W, int H) FrameSize(double widthPt, double heightPt, double scale, int maxEdge = 1280)
    {
        double pw = widthPt * scale, ph = heightPt * scale;
        var longEdge = Math.Max(pw, ph);
        var k = longEdge > maxEdge ? maxEdge / longEdge : 1.0;
        return (Math.Max(1, (int)Math.Round(pw * k, MidpointRounding.AwayFromZero)), Math.Max(1, (int)Math.Round(ph * k, MidpointRounding.AwayFromZero)));
    }

    /// <summary>Whether a frame pixel lies on the frame. Out-of-bounds points are rejected, never clamped.</summary>
    public bool OnFrame(double x, double y) => x >= 0 && y >= 0 && x < ShotW && y < ShotH;

    public (double X, double Y) ToGlobal(double x, double y)
    {
        var gx = Display.X + (x + 0.5) * Display.WidthPt / ShotW;
        var gy = Display.Y + (y + 0.5) * Display.HeightPt / ShotH;
        return (Math.Round(gx * 10, MidpointRounding.AwayFromZero) / 10, Math.Round(gy * 10, MidpointRounding.AwayFromZero) / 10);
    }

    /// <summary>Global point to frame pixel, or null when it is not on this display.</summary>
    public (int X, int Y)? ToShot(double gx, double gy)
    {
        double lx = gx - Display.X, ly = gy - Display.Y;
        if (lx < 0 || lx >= Display.WidthPt || ly < 0 || ly >= Display.HeightPt) return null;
        return ((int)(lx * ShotW / Display.WidthPt), (int)(ly * ShotH / Display.HeightPt));
    }

    /// <summary>A global rect as a frame-pixel rect, clipped to the frame; null when off the frame.</summary>
    public (int X, int Y, int W, int H)? RectToShot(double x, double y, double w, double h)
    {
        double sx = ShotW / Display.WidthPt, sy = ShotH / Display.HeightPt;
        double x0 = Math.Max(0, (x - Display.X) * sx), y0 = Math.Max(0, (y - Display.Y) * sy);
        double x1 = Math.Min(ShotW, (x + w - Display.X) * sx), y1 = Math.Min(ShotH, (y + h - Display.Y) * sy);
        if (!(x1 > x0 && y1 > y0)) return null;
        return (R(x0), R(y0), Math.Max(1, R(x1 - x0)), Math.Max(1, R(y1 - y0)));
    }

    static int R(double v) => (int)Math.Round(v, MidpointRounding.AwayFromZero);
}
