using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>
/// The monitors, in physical pixels of the virtual screen (the helper is per-monitor
/// DPI aware v2). A display's id is its device number (\\.\DISPLAY2 is 2), stable while
/// the monitor stays plugged in; scale is its DPI over 96.
/// </summary>
static class Displays
{
    public sealed record Monitor(DisplayGeometry Geometry, bool Primary, IntPtr Handle);

    public static List<Monitor> All()
    {
        var list = new List<Monitor>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr h, IntPtr _, ref RECT _, IntPtr _) =>
        {
            var info = new MONITORINFOEX { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<MONITORINFOEX>() };
            if (!GetMonitorInfoW(h, ref info)) return true;
            var r = info.rcMonitor;
            var scale = GetDpiForMonitor(h, 0, out var dpi, out _) == 0 && dpi > 0 ? dpi / 96.0 : 1.0;
            var digits = new string((info.szDevice ?? "").Where(char.IsDigit).ToArray());
            var id = uint.TryParse(digits, out var n) && n > 0 ? n : (uint)(list.Count + 1);
            list.Add(new Monitor(new DisplayGeometry(id, r.Left, r.Top, r.Width, r.Height, scale), (info.dwFlags & MONITORINFOF_PRIMARY) != 0, h));
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static Dictionary<string, object?> Json(Monitor m) => new()
    {
        ["id"] = m.Geometry.Id, ["x"] = m.Geometry.X, ["y"] = m.Geometry.Y, ["width_pt"] = m.Geometry.WidthPt,
        ["height_pt"] = m.Geometry.HeightPt, ["scale"] = m.Geometry.Scale, ["main"] = m.Primary,
    };

    public static (double X, double Y)? Pointer() => GetCursorPos(out var p) ? (p.X, p.Y) : null;

    public static Monitor? ById(uint id) => All().FirstOrDefault(m => m.Geometry.Id == id);

    /// <summary>The display under the pointer, else the primary.</summary>
    public static Monitor UnderPointer()
    {
        var all = All();
        var p = Pointer();
        return all.FirstOrDefault(m => p is { } q && m.Geometry.Contains(q.X, q.Y)) ?? all.FirstOrDefault(m => m.Primary) ?? all[0];
    }

    /// <summary>The display holding most of `rect` (x, y, w, h), else the primary.</summary>
    public static Monitor For((double X, double Y, double W, double H)? rect)
    {
        var all = All();
        if (rect is { } r)
        {
            Monitor? best = null;
            double area = 0;
            foreach (var m in all)
            {
                var g = m.Geometry;
                var w = Math.Min(r.X + r.W, g.X + g.WidthPt) - Math.Max(r.X, g.X);
                var h = Math.Min(r.Y + r.H, g.Y + g.HeightPt) - Math.Max(r.Y, g.Y);
                if (w > 0 && h > 0 && w * h > area) { area = w * h; best = m; }
            }
            if (best is not null) return best;
        }
        return all.FirstOrDefault(m => m.Primary) ?? all[0];
    }

    public static bool OnAny(double x, double y) => All().Any(m => m.Geometry.Contains(x, y));
}
