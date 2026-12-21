using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>A running app as the contract names it: its name, its "bundle" (the executable's file name), its pid.</summary>
sealed record AppInfo(int Pid, string Name, string Bundle)
{
    public Dictionary<string, object?> Json() => Contract.App(Name, Bundle, Pid);
}

/// <summary>One top-level window with its handle.</summary>
sealed record Win(IntPtr Hwnd, ListedWindow Listed, string Class);

/// <summary>Processes and their windows: names, z-order, the frontmost app, elevation, the foreground.</summary>
static class Apps
{
    static readonly ConcurrentDictionary<string, string> Descriptions = new(StringComparer.OrdinalIgnoreCase);

    public static string? ImagePath(int pid)
    {
        var h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            var sb = new StringBuilder(1024);
            var size = sb.Capacity;
            return QueryFullProcessImageNameW(h, 0, sb, ref size) ? sb.ToString() : null;
        }
        finally { CloseHandle(h); }
    }

    /// <summary>The app's name a person would say: the executable's file description, else its file name.</summary>
    public static AppInfo Info(int pid)
    {
        var path = ImagePath(pid);
        if (path is null)
        {
            string name;
            try { name = Process.GetProcessById(pid).ProcessName; } catch (Exception) { name = ""; }
            return new AppInfo(pid, name, name.Length > 0 ? name.ToLowerInvariant() + ".exe" : "");
        }
        var file = Path.GetFileName(path);
        var desc = Descriptions.GetOrAdd(path, p =>
        {
            try { return FileVersionInfo.GetVersionInfo(p).FileDescription?.Trim() ?? ""; } catch (Exception) { return ""; }
        });
        var display = desc.Length > 0 ? desc : Path.GetFileNameWithoutExtension(file);
        return new AppInfo(pid, display, file.ToLowerInvariant());
    }

    /// <summary>A UWP app's frame belongs to ApplicationFrameHost: the app is the process of its CoreWindow.</summary>
    public static int ResolvedPid(IntPtr hwnd)
    {
        var pid = PidOf(hwnd);
        if (ClassName(hwnd) != "ApplicationFrameWindow") return pid;
        var real = pid;
        EnumChildWindows(hwnd, (child, _) =>
        {
            var p = PidOf(child);
            if (p != pid) { real = p; return false; }
            return true;
        }, IntPtr.Zero);
        return real;
    }

    /// <summary>Every top-level window, front to back.</summary>
    public static List<Win> TopLevel()
    {
        var hwnds = new List<IntPtr>();
        EnumWindows((h, _) => { hwnds.Add(h); return true; }, IntPtr.Zero);
        var names = new Dictionary<int, AppInfo>();
        var output = new List<Win>();
        foreach (var h in hwnds)
        {
            var visible = IsWindowVisible(h);
            if (!visible) continue;
            var r = Bounds(h);
            var ex = ExStyle(h);
            var pid = ResolvedPid(h);
            if (!names.TryGetValue(pid, out var info)) names[pid] = info = Info(pid);
            var cls = ClassName(h);
            output.Add(new Win(h, new ListedWindow(
                pid, info.Name, WindowText(h), r.Left, r.Top, r.Width, r.Height,
                Visible: true, Cloaked: IsCloaked(h), Minimized: IsIconic(h),
                ToolWindow: (ex & WS_EX_TOOLWINDOW) != 0, AppWindow: (ex & WS_EX_APPWINDOW) != 0,
                Owned: GetWindow(h, GW_OWNER) != IntPtr.Zero,
                Transparent: (ex & WS_EX_TRANSPARENT) != 0 && (ex & WS_EX_LAYERED) != 0), cls));
        }
        return output;
    }

    public static AppInfo? Frontmost()
    {
        var h = GetForegroundWindow();
        if (h == IntPtr.Zero) return null;
        var root = GetAncestor(h, GA_ROOT);
        return Info(ResolvedPid(root == IntPtr.Zero ? h : root));
    }

    /// <summary>The frontmost app, or when it is one of `excluded`, the owner of the topmost normal window below it.</summary>
    public static AppInfo? FrontmostOther(IReadOnlySet<int> excluded)
    {
        var f = Frontmost();
        if (f is not null && !excluded.Contains(f.Pid)) return f;
        var pid = WindowStack.FrontmostOther(TopLevel().Select(w => w.Listed), excluded);
        return pid is { } p ? Info(p) : null;
    }

    /// <summary>
    /// A running app with a window, the way main names it: its name, its exe, an AppUserModelID
    /// of one of its windows, its full exe path, or a whole word of its name ("Word" for the
    /// running "Microsoft Word"). The frontmost first (RunningAppMatch).
    /// </summary>
    public static AppInfo? Find(string nameOrBundle)
    {
        if (nameOrBundle.Trim().Length == 0) return null;
        var windows = TopLevel().Where(w => WindowStack.IsAppWindow(w.Listed)).ToList();
        var pids = windows.Select(w => w.Listed.Pid).Distinct().ToList();
        var infos = pids.Select(Info).ToList();
        var running = pids.Select((pid, i) => new RunningApp(infos[i].Name, infos[i].Bundle, ImagePath(pid))).ToList();
        IEnumerable<string> AppIdsOf(int i) =>
            windows.Where(w => w.Listed.Pid == pids[i]).Select(w => AppIds.Of(w.Hwnd)).OfType<string>();
        return RunningAppMatch.Pick(nameOrBundle, running, AppIdsOf) is { } index ? infos[index] : null;
    }

    /// <summary>The app's windows a read walks: every shown top-level window of it, front to back.</summary>
    public static List<Win> WindowsOf(int pid) =>
        TopLevel().Where(w => w.Listed.Pid == pid && !w.Listed.Cloaked && !w.Listed.Minimized && w.Listed.Width > 1 && w.Listed.Height > 1).ToList();

    /// <summary>The app's frontmost normal window.</summary>
    public static Win? FrontWindow(int pid) => TopLevel().FirstOrDefault(w => w.Listed.Pid == pid && WindowStack.IsAppWindow(w.Listed));

    /// <summary>The pid owning the topmost window under a point (click-through windows looked through).</summary>
    public static int? PidAt(double x, double y)
    {
        var h = WindowFromPoint(new POINT { X = (int)Math.Round(x), Y = (int)Math.Round(y) });
        if (h != IntPtr.Zero)
        {
            var root = GetAncestor(h, GA_ROOT);
            return ResolvedPid(root == IntPtr.Zero ? h : root);
        }
        return WindowStack.OwnerAt(x, y, TopLevel().Select(w => w.Listed));
    }

    static readonly Lazy<bool> SelfElevated = new(() => Elevated(Environment.ProcessId) == true);

    /// <summary>Whether a process runs elevated: true, false, or null when it can't be told.</summary>
    public static bool? Elevated(int pid)
    {
        var h = pid == Environment.ProcessId ? GetCurrentProcess() : OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            if (!OpenProcessToken(h, TOKEN_QUERY, out var token))
                return System.Runtime.InteropServices.Marshal.GetLastWin32Error() == ERROR_ACCESS_DENIED ? true : null;
            try { return GetTokenInformation(token, TokenElevation, out var e, sizeof(int), out _) ? e != 0 : null; }
            finally { CloseHandle(token); }
        }
        finally { if (pid != Environment.ProcessId) CloseHandle(h); }
    }

    /// <summary>UIPI: an app running as administrator can't be read or driven by a helper that isn't.</summary>
    public static bool BlockedByElevation(int pid) => !SelfElevated.Value && Elevated(pid) == true;

    public const string ElevatedMessage = "That app is running as administrator, so Cowork can't control it.";

    /// <summary>Brings a window to the front. Windows lets a background process do that only in
    /// some cases. First plainly; then after a tagged Alt tap, which makes this process the last
    /// to have had input; last with this thread's input attached to the foreground window's
    /// thread, so the foreground lock lets it through. The caller waits for the result (FrontRule).</summary>
    public static bool Foreground(IntPtr hwnd, Poster poster)
    {
        if (hwnd == IntPtr.Zero) return false;
        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        if (GetForegroundWindow() == hwnd) return true;
        if (SetForegroundWindow(hwnd) && GetForegroundWindow() == hwnd) return true;
        poster.WithAltHeld(() => { SetForegroundWindow(hwnd); BringWindowToTop(hwnd); });
        if (GetForegroundWindow() == hwnd) return true;
        var front = GetForegroundWindow();
        var mine = GetCurrentThreadId();
        var theirs = front == IntPtr.Zero ? 0u : GetWindowThreadProcessId(front, out _);
        var attached = theirs != 0 && theirs != mine && AttachThreadInput(mine, theirs, true);
        try
        {
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        finally
        {
            if (attached) AttachThreadInput(mine, theirs, false);
        }
        return GetForegroundWindow() == hwnd;
    }
}
