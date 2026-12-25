// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

/// <summary>One row of the element table as the contract sends it. x and y are the element's centre in frame pixels.</summary>
public sealed record ElementItem(
    string Role, string Name, string? Value, bool Enabled, string? Layer, string? Dialog,
    int X, int Y, int W, int H, string Path = "")
{
    public int N { get; set; }
    /// <summary>The element with the keyboard focus: sent only when true, as main reads it (the Mac helper's parity).</summary>
    public bool Focused { get; init; }

    public Dictionary<string, object?> Json()
    {
        var json = new Dictionary<string, object?>
        {
            ["n"] = N, ["role"] = Role, ["name"] = Name, ["value"] = Value, ["enabled"] = Enabled,
            ["layer"] = Layer, ["dialog"] = Dialog,
            ["x"] = X, ["y"] = Y, ["w"] = W, ["h"] = H, ["secure"] = false, ["path"] = Path,
        };
        if (Focused) json["focused"] = true;
        return json;
    }
}

/// <summary>What the helper remembers about a listed element and reads again right before acting on it.</summary>
public sealed record ElementSnapshot(string Role, string Name, double[] Frame, bool Enabled, int Pid)
{
    public (double X, double Y)? Center => Frame.Length == 4 ? (Frame[0] + Frame[2] / 2, Frame[1] + Frame[3] / 2) : null;
}

public static class ElementCheck
{
    /// <summary>Frames may differ this much from rounding alone.</summary>
    public const double Tolerance = 1.0;

    /// <summary>null when `now` is still the element the table listed; otherwise why not (`stale_target`).</summary>
    public static string? Changed(ElementSnapshot then, ElementSnapshot? now)
    {
        if (now is null) return "The element is gone.";
        if (now.Pid != then.Pid) return "The element is in another app now.";
        if (now.Role != then.Role) return "The element's role changed.";
        if (now.Name != then.Name) return "The element's label changed.";
        if (now.Frame.Length != 4 || then.Frame.Length != 4) return "The element's frame is unknown.";
        for (var i = 0; i < 4; i++)
            if (Math.Abs(now.Frame[i] - then.Frame[i]) > Tolerance) return "The element moved since the screenshot.";
        return null;
    }
}

/// <summary>One listed element: the row, plus the helper's handle and snapshot.</summary>
public sealed class ElementEntry<TRef>(ElementItem item, bool actionable, ElementSnapshot snapshot, TRef reference)
{
    public ElementItem Item { get; } = item;
    public bool Actionable { get; } = actionable;
    public ElementSnapshot Snapshot { get; } = snapshot;
    public TRef Ref { get; } = reference;
}

public static class ElementNaming
{
    public const int TextLimit = 60;

    /// <summary>Whitespace collapsed, capped at 60 characters.</summary>
    public static string Capped(string s) =>
        Cowork.ComputerCore.Json.Prefix(string.Join(' ', s.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)), TextLimit);

    /// <summary>The first non-empty of name, help text, placeholder, automation id. Generated ids name nothing.</summary>
    public static string Name(string title, string label, string placeholder, string identifier)
    {
        var id = LooksGenerated(identifier) ? "" : identifier;
        return Capped(new[] { title, label, placeholder, id }.FirstOrDefault(s => s.Trim().Length > 0) ?? "");
    }

    /// <summary>Automation ids that are numbers or GUID-like name nothing a person would say.</summary>
    public static bool LooksGenerated(string id) =>
        id.Length == 0 || id.All(c => char.IsDigit(c) || c == '-' || c == '{' || c == '}') || id.StartsWith("_NS:", StringComparison.Ordinal);

    /// <summary>`names` (outermost first) as an item's path: the last three, joined.</summary>
    public static string Path(IReadOnlyList<string> names) => string.Join(" > ", names.Skip(Math.Max(0, names.Count - 3)));
}

/// <summary>
/// Which of an app's windows a read walks (contract v1.7, `other_windows`): the window the
/// person is in (the first that doesn't float, the foreground one first) and the ones that
/// float on the app (a dialog, a menu: `transient`), all of them. The app's other windows are only named, so two windows of one
/// app (two Chrome windows, each with a form) never read as one.
/// </summary>
public static class WindowScope
{
    /// <summary>At most this many other windows are named.</summary>
    public const int MaxNamed = 10;

    public static (List<int> Walked, List<int> Named) Split(int count, ISet<int> transient)
    {
        var main = Enumerable.Range(0, count).Where(i => !transient.Contains(i)).DefaultIfEmpty(-1).First();
        var walked = Enumerable.Range(0, count).Where(i => i == main || transient.Contains(i)).ToList();
        var named = Enumerable.Range(0, count).Where(i => i != main && !transient.Contains(i)).Take(MaxNamed).ToList();
        return (walked, named);
    }

    /// <summary>The other windows' titles, as the read lists them: capped, untitled ones left out.</summary>
    public static List<string> Titles(IEnumerable<string> raw) =>
        raw.Select(ElementNaming.Capped).Where(t => t.Length > 0).ToList();
}

public static class ElementOrdering
{
    public const int DefaultLimit = 150;

    /// <summary>Open menus, sheets and dialogs first; then enabled actionable elements, then disabled
    /// ones, then the rest; each group in reading order. Capped at `limit` and numbered from 1.</summary>
    public static (List<ElementEntry<T>> Entries, bool Cut) Numbered<T>(IReadOnlyList<ElementEntry<T>> items, int limit = DefaultLimit)
    {
        static int Group(ElementEntry<T> e) => (e.Item.Layer is null ? 3 : 0) + (e.Actionable ? (e.Item.Enabled ? 0 : 1) : 2);
        var sorted = items.Select((e, i) => (e, i))
            .OrderBy(t => Group(t.e)).ThenBy(t => FloorDiv(t.e.Item.Y, 8)).ThenBy(t => t.e.Item.X).ThenBy(t => t.i)
            .Select(t => t.e).Take(Math.Max(0, limit)).ToList();
        for (var i = 0; i < sorted.Count; i++) sorted[i].Item.N = i + 1;
        return (sorted, items.Count > sorted.Count);
    }

    // Swift's `/` truncates toward zero; keep it identical.
    static int FloorDiv(int a, int b) => a / b;
}

/// <summary>The helper's last few tables, so a command written against a table seen a moment ago still resolves.</summary>
public sealed class ElementTableStore<T>(int capacity = 8)
{
    readonly List<string> order = [];
    readonly Dictionary<string, (int Pid, Dictionary<int, ElementEntry<T>> ByN)> tables = [];
    public int Capacity { get; } = capacity;

    public void Add(string id, int pid, IEnumerable<ElementEntry<T>> entries)
    {
        var byN = new Dictionary<int, ElementEntry<T>>();
        foreach (var e in entries) byN[e.Item.N] = e;
        order.Remove(id);
        tables[id] = (pid, byN);
        order.Add(id);
        while (order.Count > Capacity)
        {
            tables.Remove(order[0]);
            order.RemoveAt(0);
        }
    }

    public bool Has(string table) => tables.ContainsKey(table);
    public int? PidOf(string table) => tables.TryGetValue(table, out var t) ? t.Pid : null;
    public ElementEntry<T>? Lookup(string table, int n) =>
        tables.TryGetValue(table, out var t) && t.ByN.TryGetValue(n, out var e) ? e : null;
}
