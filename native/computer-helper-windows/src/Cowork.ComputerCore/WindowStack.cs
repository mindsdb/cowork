namespace Cowork.ComputerCore;

/// <summary>One top-level window as EnumWindows lists it, front to back (z-order).</summary>
public sealed record ListedWindow(
    int Pid, string App, string Title,
    double X, double Y, double Width, double Height,
    bool Visible, bool Cloaked, bool Minimized, bool ToolWindow, bool AppWindow, bool Owned,
    bool Transparent = false)
{
    public bool Contains(double x, double y) => x >= X && x < X + Width && y >= Y && y < Y + Height;
}

/// <summary>One app window the person can see, as `windows` (contract v1.4) lists it.</summary>
public sealed record VisibleWindow(int Pid, string App, string Title, double X, double Y, double Width, double Height);

public static class WindowStack
{
    /// <summary>A normal app window: shown, not cloaked (another virtual desktop, a suspended
    /// UWP frame), not minimised, not a tool window unless it asks for the taskbar, not owned
    /// unless it asks for the taskbar, at least 50 px each way.</summary>
    public static bool IsAppWindow(ListedWindow w) =>
        w.Visible && !w.Cloaked && !w.Minimized && (w.AppWindow || (!w.ToolWindow && !w.Owned))
        && w.Width >= 50 && w.Height >= 50;

    /// <summary>The normal app windows on screen, front to back. Titles capped at 200 characters.</summary>
    public static List<VisibleWindow> AppWindows(IEnumerable<ListedWindow> windows) =>
        windows.Where(IsAppWindow)
            .Select(w => new VisibleWindow(w.Pid, w.App, Json.Prefix(w.Title, 200), w.X, w.Y, w.Width, w.Height))
            .ToList();

    /// <summary>The owner of the topmost window under `point`, at any level (menus and dialogs
    /// included). Click-through (transparent) and cloaked windows are looked through.</summary>
    public static int? OwnerAt(double x, double y, IEnumerable<ListedWindow> windows)
    {
        foreach (var w in windows)
            if (w.Visible && !w.Cloaked && !w.Minimized && !w.Transparent && w.Contains(x, y)) return w.Pid;
        return null;
    }

    /// <summary>The frontmost app that isn't one of `excluded`: the topmost normal window's owner.</summary>
    public static int? FrontmostOther(IEnumerable<ListedWindow> windows, IReadOnlySet<int> excluded) =>
        windows.Where(IsAppWindow).Select(w => (int?)w.Pid).FirstOrDefault(pid => pid is { } p && !excluded.Contains(p));

    /// <summary>An app's own top-level window wherever it is: on another virtual desktop
    /// (cloaked) or minimised included. Its app runs (contract v1.7 `windows.running`).</summary>
    public static bool IsRunningAppWindow(ListedWindow w) =>
        w.Visible && (w.AppWindow || (!w.ToolWindow && !w.Owned));

    /// <summary>
    /// The apps that run, as pids, each once and none `excluded`: the front one first, then
    /// those with a window shown (front to back), then those with one elsewhere (another
    /// virtual desktop, minimised). ENG-5770 owner retest: only shown windows counted.
    /// </summary>
    public static List<int> RunningPids(int? front, IEnumerable<ListedWindow> windows, IReadOnlySet<int> excluded)
    {
        var listed = windows.ToList();
        var order = (front is { } f ? new[] { f } : [])
            .Concat(listed.Where(IsAppWindow).Select(w => w.Pid))
            .Concat(listed.Where(IsRunningAppWindow).Select(w => w.Pid));
        var seen = new HashSet<int>(excluded);
        return order.Where(seen.Add).ToList();
    }
}
