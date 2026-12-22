using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Cowork.ComputerCore;
using Interop.UIAutomationClient;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>
/// Window steps and menu paths by voice (contract v1.10, ENG-5836), the Swift helper's WindowSteps on a PC.
/// `window` {op, id (the window's handle, as `windows` lists it), x, y, width, height, side} and `menu`
/// {path} answer {ok, op|path} or {ok: false, error}: bad_command, no_such_window, own_window,
/// not_settable, no_menu, element_missing, element_disabled, permission_missing.
/// </summary>
static class WindowSteps
{
    const int WindowPatternId = 10009;

    static Dictionary<string, object?> Fail(string error) => new() { ["ok"] = false, ["error"] = error };

    public static Dictionary<string, object?> Run(JsonObject p, IReadOnlySet<int> owners, Poster poster)
    {
        var op = Json.Str(p["op"]) ?? "";
        if (!WindowOps.Ops.Contains(op)) return Fail("bad_command");
        var id = Json.Number(p["id"]);
        if (id is not { } raw || raw <= 0) return Fail("bad_command");
        var hwnd = new IntPtr((long)raw);
        if (!IsWindow(hwnd)) return Fail("no_such_window");
        var pid = Apps.ResolvedPid(hwnd);
        if (owners.Contains(pid)) return Fail("own_window");
        if (!Executor.Harness.Allows(pid)) return Fail("harness_blocked");
        if (Apps.BlockedByElevation(pid)) return Fail("permission_missing");
        switch (op)
        {
            case "raise":
                return Result(op, Apps.Foreground(hwnd, poster), hwnd);
            case "close":
                // WindowPattern's Close, as the window's own close button; else the close message.
                if (WindowPattern(hwnd) is { } closer) { try { closer.Close(); return Result(op, true, hwnd); } catch (Exception) { } }
                return Result(op, PostMessageW(hwnd, WM_CLOSE, UIntPtr.Zero, IntPtr.Zero), hwnd);
            case "minimize":
                return Result(op, Visual(hwnd, WindowVisualState.WindowVisualState_Minimized, SW_MINIMIZE), hwnd);
            case "restore":
                return Result(op, Visual(hwnd, WindowVisualState.WindowVisualState_Normal, SW_RESTORE), hwnd);
            case "maximize":
                return Result(op, Visual(hwnd, WindowVisualState.WindowVisualState_Maximized, SW_MAXIMIZE), hwnd);
        }
        // move, resize, frame, tile: from a normal state, inside its monitor's work area.
        if (IsIconic(hwnd) || IsZoomed(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        if (!GetWindowRect(hwnd, out var r)) return Fail("no_such_window");
        var work = WorkArea(hwnd) ?? new Box(r.Left, r.Top, r.Width, r.Height);
        var frame = WindowOps.Frame(op, new Box(r.Left, r.Top, r.Width, r.Height), work,
            Json.Number(p["x"]), Json.Number(p["y"]), Json.Number(p["width"]), Json.Number(p["height"]), Json.Str(p["side"]));
        if (frame is not { } f) return Fail("bad_command");
        if (!SetWindowPos(hwnd, IntPtr.Zero, (int)f.X, (int)f.Y, (int)f.Width, (int)f.Height, SWP_NOZORDER | SWP_NOACTIVATE)) return Fail("not_settable");
        return Result(op, true, hwnd);
    }

    static Dictionary<string, object?> Result(string op, bool ok, IntPtr hwnd)
    {
        var output = new Dictionary<string, object?> { ["ok"] = ok, ["op"] = op };
        if (GetWindowRect(hwnd, out var r)) output["frame"] = new Dictionary<string, object?> { ["x"] = r.Left, ["y"] = r.Top, ["width"] = r.Width, ["height"] = r.Height };
        return output;
    }

    static IUIAutomationWindowPattern? WindowPattern(IntPtr hwnd)
    {
        try { return Uia.A.ElementFromHandle(hwnd)?.GetCurrentPattern(WindowPatternId) as IUIAutomationWindowPattern; }
        catch (Exception) { return null; }
    }

    /// <summary>Minimised, normal or maximised: through WindowPattern when the window offers it, else ShowWindow.</summary>
    static bool Visual(IntPtr hwnd, WindowVisualState state, int show)
    {
        if (WindowPattern(hwnd) is { } w)
        {
            try { w.SetWindowVisualState(state); return true; } catch (Exception) { }
        }
        ShowWindow(hwnd, show);
        return state switch
        {
            WindowVisualState.WindowVisualState_Minimized => IsIconic(hwnd),
            WindowVisualState.WindowVisualState_Maximized => IsZoomed(hwnd),
            _ => !IsIconic(hwnd) && !IsZoomed(hwnd),
        };
    }

    /// <summary>The work area (no taskbar) of the monitor holding most of the window.</summary>
    static Box? WorkArea(IntPtr hwnd)
    {
        var m = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        var info = new MONITORINFOEX { cbSize = Marshal.SizeOf<MONITORINFOEX>() };
        if (m == IntPtr.Zero || !GetMonitorInfoW(m, ref info)) return null;
        var w = info.rcWork;
        return new Box(w.Left, w.Top, w.Width, w.Height);
    }

    // ---- menu --------------------------------------------------------------------------

    /// <summary>The front app's menu item by its path, pressed: UI Automation's MenuBar, each level's
    /// MenuItem expanded, the last invoked. A path that stops matching closes what it opened.</summary>
    public static Dictionary<string, object?> Menu(JsonObject p, IReadOnlySet<int> owners)
    {
        var path = (p["path"] as JsonArray)?.Select(n => Json.Str(n) ?? "").Where(s => s.Length > 0).Take(6).ToList() ?? [];
        if (path.Count == 0) return Fail("bad_command");
        var front = GetForegroundWindow();
        if (front == IntPtr.Zero) return Fail("no_menu");
        var root = GetAncestor(front, GA_ROOT);
        var pid = Apps.ResolvedPid(root);
        if (owners.Contains(pid)) return Fail("own_window");
        if (!Executor.Harness.Allows(pid)) return Fail("harness_blocked");
        if (Apps.BlockedByElevation(pid)) return Fail("permission_missing");
        if (Uia.FromHandle(root) is not { } window || Bar(window) is not { } bar) return Fail("no_menu");
        var levels = new List<List<Uia.Node>> { Items(bar) };
        Uia.Node? opened = null;
        IReadOnlyList<string> Titles(int level, IReadOnlyList<int> chosen)
        {
            if (level >= levels.Count && chosen.Count > 0 && chosen[^1] < levels[level - 1].Count)
            {
                var parent = levels[level - 1][chosen[^1]];
                if (parent.ExpandAvailable) { Expand(parent.El); opened ??= parent; Thread.Sleep(150); }
                levels.Add(Submenu(parent, pid));
            }
            return level < levels.Count ? levels[level].Select(n => n.Name).ToList() : [];
        }
        var picked = WindowOps.MenuPathIndexes(path, Titles);
        if (picked is null) { Close(opened); return Fail("element_missing"); }
        var leaf = levels[picked.Length - 1][picked[^1]];
        if (!leaf.Enabled) { Close(opened); return Fail("element_disabled"); }
        var ok = Uia.Invoke(leaf.El) || (leaf.ExpandAvailable && Expand(leaf.El));
        return new() { ["ok"] = ok, ["path"] = path };
    }

    static Uia.Node? Bar(Uia.Node window)
    {
        try
        {
            var cond = Uia.A.CreatePropertyCondition(Uia.ControlType, RoleMap.MenuBar);
            var all = window.El.FindAllBuildCache(TreeScope.TreeScope_Descendants, cond, Uia.Cache);
            var bars = new List<Uia.Node>();
            for (var i = 0; i < (all?.Length ?? 0); i++) bars.Add(Uia.Read(all!.GetElement(i)));
            // A classic window has two: the title bar's "System" menu and the app's own.
            return bars.FirstOrDefault(b => !string.Equals(b.Name, "System", StringComparison.OrdinalIgnoreCase)) ?? null;
        }
        catch (Exception) { return null; }
    }

    static List<Uia.Node> Items(Uia.Node parent) => Uia.Children(parent).Where(n => n.ControlType == RoleMap.MenuItem).ToList();

    /// <summary>An expanded item's submenu: its own children (WinUI, WPF), or the popup menu a classic
    /// menu opens as a top-level window of the same process, named after the item.</summary>
    static List<Uia.Node> Submenu(Uia.Node item, int pid)
    {
        var own = Uia.Children(item);
        var direct = own.Where(n => n.ControlType == RoleMap.MenuItem).ToList();
        if (direct.Count > 0) return direct;
        if (own.FirstOrDefault(n => n.ControlType == RoleMap.Menu) is { } inner) return Items(inner);
        try
        {
            var cond = Uia.A.CreateAndCondition(Uia.A.CreatePropertyCondition(Uia.ControlType, RoleMap.Menu), Uia.A.CreatePropertyCondition(Uia.ProcessId, pid));
            var all = Uia.A.GetRootElement().FindAllBuildCache(TreeScope.TreeScope_Children, cond, Uia.Cache);
            var menus = new List<Uia.Node>();
            for (var i = 0; i < (all?.Length ?? 0); i++) menus.Add(Uia.Read(all!.GetElement(i)));
            var menu = menus.FirstOrDefault(m => string.Equals(m.Name, item.Name, StringComparison.OrdinalIgnoreCase)) ?? menus.LastOrDefault();
            return menu is null ? [] : Items(menu);
        }
        catch (Exception) { return []; }
    }

    static bool Expand(IUIAutomationElement el)
    {
        try { (el.GetCurrentPattern(Uia.ExpandCollapsePattern) as IUIAutomationExpandCollapsePattern)?.Expand(); return true; }
        catch (Exception) { return false; }
    }

    static void Close(Uia.Node? top)
    {
        if (top is null) return;
        try { (top.El.GetCurrentPattern(Uia.ExpandCollapsePattern) as IUIAutomationExpandCollapsePattern)?.Collapse(); } catch (Exception) { }
    }
}
