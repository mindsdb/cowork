using Cowork.ComputerCore;
using Interop.UIAutomationClient;

namespace CoworkComputerHelper;

/// <summary>
/// A browser's tabs on Windows (the Mac reads them with AppleScript): its tab
/// strip through UI Automation, every tab of each of its windows (front window
/// first, at most 200), and a switch that selects one and brings its window up.
/// Edge, Chrome, Brave, Firefox and any browser whose tab strip is a UIA tab
/// control. Addresses aren't read here: `url` is empty.
/// </summary>
static class Tabs
{
    public const int MaxTabs = 200;

    sealed record Strip(Win Window, List<Uia.Node> Tabs);

    static List<Strip> Strips(int pid)
    {
        var output = new List<Strip>();
        foreach (var w in Apps.TopLevel().Where(w => w.Listed.Pid == pid && WindowStack.IsAppWindow(w.Listed)))
        {
            var root = Uia.FromHandle(w.Hwnd);
            if (root is null) continue;
            var tabs = new List<Uia.Node>();
            try
            {
                var strip = root.El.FindFirst(TreeScope.TreeScope_Descendants, Uia.A.CreatePropertyCondition(Uia.ControlType, RoleMap.Tab));
                if (strip is not null)
                {
                    var arr = strip.FindAllBuildCache(TreeScope.TreeScope_Descendants, Uia.A.CreatePropertyCondition(Uia.ControlType, RoleMap.TabItem), Uia.Cache);
                    for (var i = 0; arr is not null && i < arr.Length && tabs.Count < MaxTabs; i++) tabs.Add(Uia.Read(arr.GetElement(i)));
                }
            }
            catch (Exception) { }
            output.Add(new Strip(w, tabs));
        }
        return output;
    }

    static AppInfo Running(string app) =>
        Apps.Find(app) ?? throw new Failure("open_not_found", $"{app} isn't open.");

    public static Dictionary<string, object?> List(string app)
    {
        var info = Running(app);
        if (Apps.BlockedByElevation(info.Pid)) throw new Failure("permission_missing", Apps.ElevatedMessage);
        var tabs = new List<Dictionary<string, object?>>();
        var strips = Strips(info.Pid);
        for (var w = 0; w < strips.Count && tabs.Count < MaxTabs; w++)
            for (var t = 0; t < strips[w].Tabs.Count && tabs.Count < MaxTabs; t++)
                tabs.Add(new()
                {
                    ["window"] = w + 1, ["tab"] = t + 1, ["title"] = Json.Prefix(strips[w].Tabs[t].Name, 300), ["url"] = "",
                    ["active"] = strips[w].Tabs[t].Selected,
                });
        return new() { ["tabs"] = tabs };
    }

    /// <summary>Selects a tab and brings its window up. Runs on the act queue. A stop pending refuses
    /// it; the fallback click lands only on the browser's own window (TabClick).</summary>
    public static Dictionary<string, object?> Switch(string app, int window, int tab, Poster poster, IReadOnlySet<int> ownerPids, Func<bool> stopPending)
    {
        if (stopPending()) throw new Failure("stopped", "Stopped by the person.");
        var info = Running(app);
        if (Apps.BlockedByElevation(info.Pid)) throw new Failure("permission_missing", Apps.ElevatedMessage);
        if (!Executor.Harness.Allows(info.Pid)) throw new Failure("harness_blocked", "That app isn't one the test harness started.");
        var strips = Strips(info.Pid);
        if (window < 1 || window > strips.Count || tab < 1 || tab > strips[window - 1].Tabs.Count)
            throw new Failure("element_missing", "That tab isn't open anymore.");
        var strip = strips[window - 1];
        var node = strip.Tabs[tab - 1];
        Apps.Foreground(strip.Window.Hwnd, poster);
        if (!Uia.Select(node.El) && !Uia.Invoke(node.El))
        {
            if (node.Rect is not { } r) throw new Failure("element_missing", "That tab isn't open anymore.");
            double x = r[0] + r[2] / 2, y = r[1] + r[3] / 2;
            if (TabClick.Refusal(stopPending(), Apps.PidAt(x, y), info.Pid, ownerPids) is { } refused) throw new Failure(refused.Code, refused.Message);
            foreach (var e in EventPlanner.Plan(new Command.Click(x, y, MouseButton.Left, 1)))
            {
                if (stopPending()) throw new Failure("stopped", "Stopped by the person.");
                if (e.Kind == OSEvent.EventKind.Sleep) Thread.Sleep(e.Ms);
                else poster.Post(e);
            }
        }
        return new() { ["ok"] = true };
    }
}
