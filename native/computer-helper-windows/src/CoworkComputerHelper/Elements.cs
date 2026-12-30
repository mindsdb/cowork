// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
using System.Collections.Concurrent;
using System.Diagnostics;
using Cowork.ComputerCore;

namespace CoworkComputerHelper;

/// <summary>
/// Reads one app's element table for one frame, the Swift helper's
/// ElementReader on UI Automation. Password fields and what is under them are
/// never listed; elements whose top-left is off the frame are skipped. Open
/// menus and dialog windows are walked first so the caps never cut them.
/// </summary>
static class ElementReader
{
    /// <summary>How many unnamed controls a read names by the text inside them.</summary>
    const int MaxInnerNames = 60;

    static readonly ConcurrentDictionary<int, bool> Primed = new();

    /// <summary>Chromium and Electron build their page's tree when a UI Automation client first
    /// asks: a first read of such an app waits for it, up to 3 s for a browser, 0.3 s otherwise.</summary>
    static void Prime(int pid, List<Win> windows)
    {
        if (!Primed.TryAdd(pid, true)) return;
        var chromium = windows.FirstOrDefault(w => w.Class.StartsWith("Chrome_WidgetWin", StringComparison.Ordinal));
        if (chromium is null) return;
        var bundle = Apps.Info(pid).Bundle;
        var settle = bundle is "chrome.exe" or "msedge.exe" or "brave.exe" or "vivaldi.exe" or "opera.exe" or "chromium.exe" ? 3.0 : 0.3;
        var root = Uia.FromHandle(chromium.Hwnd);
        if (root is null) return;
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed.TotalSeconds < settle && !Uia.HasDocument(root.El)) Thread.Sleep(100);
    }

    /// <summary>A row's, a cell's or an unnamed button's name: the first text inside it, up to `depth` levels down.</summary>
    static string InnerText(List<Uia.Node> kids, int depth)
    {
        var next = new List<Uia.Node>();
        foreach (var kid in kids)
        {
            if (kid.Password) continue;
            if (kid.ControlType is RoleMap.Text or RoleMap.Edit)
            {
                var v = kid.ControlType == RoleMap.Edit && !string.IsNullOrWhiteSpace(kid.Value) ? kid.Value! : kid.Name;
                if (v.Trim().Length > 0) return ElementNaming.Capped(v);
            }
            if (kid.ControlType == RoleMap.Image && kid.Name.Length > 0) return ElementNaming.Capped(kid.Name);
            if (depth > 1) next.AddRange(Uia.Children(kid));
        }
        return depth > 1 && next.Count > 0 ? InnerText(next, depth - 1) : "";
    }

    /// <summary>A tab strip's children with its tabs cut to the selected one and those nearest it, and which are tabs.</summary>
    static (List<Uia.Node> Kids, HashSet<int> Tabs) TabsKept(List<Uia.Node> kids)
    {
        var tabAt = kids.Select((k, i) => (k, i)).Where(t => t.k.ControlType == RoleMap.TabItem).Select(t => t.i).ToList();
        var sel = tabAt.FindIndex(i => kids[i].Selected);
        var (start, end) = TabStrip.Kept(tabAt.Count, sel >= 0 ? sel : null);
        var keep = new HashSet<int>(tabAt.Skip(start).Take(end - start));
        var tabSet = new HashSet<int>(tabAt);
        var output = new List<Uia.Node>();
        var tabs = new HashSet<int>();
        for (var i = 0; i < kids.Count; i++)
        {
            if (tabSet.Contains(i) && !keep.Contains(i)) continue;
            if (keep.Contains(i)) tabs.Add(output.Count);
            output.Add(kids[i]);
        }
        return (output, tabs);
    }

    /// <summary>What a value reads as in the table: a check box's state, a field's text, a selected tab.</summary>
    static string? ValueOf(Uia.Node n, string role)
    {
        if (n.Password) return null;
        if (role == "checkbox" && n.ToggleState is { } ts) return ts == 1 ? "1" : ts == 2 ? "2" : "0";
        if (role is "radiobutton" or "tab" && n.SelectionItemAvailable) return n.Selected ? "1" : "0";
        if (n.Value is { } v) return v;
        if (role is "textarea" or "textfield" && n.TextAvailable) return Uia.CurrentText(n.El) is { } t ? Json.Prefix(t, 300) : null;
        return null;
    }

    sealed record Frame(Uia.Node Node, string Dialog, string? Layer, bool IsRoot, List<string> Above, bool IsTab, bool InTitleBar = false);

    /// <summary>The element table and, with `withText`, the text the windows show.</summary>
    public static (List<ElementEntry<Uia.Node>> Entries, bool Truncated, ReadText? Text, List<string> OtherWindows) Table(
        int pid, Mapping mapping, int limit = ElementOrdering.DefaultLimit, int maxNodes = 4000, double deadline = 0.8, bool withText = false)
    {
        // A window's text keeps its end when it doesn't all fit (ENG-5836): the sidebar comes first in reading order.
        var text = withText ? new ReadText(ReadText.Keep.End) : null;
        // A terminal app (contract v1.7): its output control is read apart, and listed as one read-only element.
        var isTerminal = TerminalText.IsTerminal(Apps.Info(pid).Bundle);
        (Uia.Node Node, ElementSnapshot Snap, (int X, int Y, int W, int H) Rect, string Path, double Area)? terminal = null;
        var windows = Apps.WindowsOf(pid);
        Prime(pid, windows);
        var clock = Stopwatch.StartNew();
        // The foreground window first, so the caps cut the windows behind it.
        var fg = Native.GetAncestor(Native.GetForegroundWindow(), Native.GA_ROOT);
        windows = windows.OrderBy(w => w.Hwnd == fg ? 0 : 1).ToList();
        var stack = new Stack<Frame>();
        var all = new List<Frame>();
        foreach (var w in windows)
        {
            var node = Uia.FromHandle(w.Hwnd);
            if (node is null) continue;
            string? layer = w.Class == "#32768" || node.ControlType == RoleMap.Menu ? "menu"
                : (w.Listed.Owned && (w.Class == "#32770" || node.Dialog || node.Modal)) ? "dialog"
                : RoleMap.Layer(node.ControlType, node.Dialog, node.Modal);
            var dialog = layer == "dialog" ? node.Name : "";
            all.Add(new Frame(node, dialog, layer, layer is not null, [], false));
        }
        // The window the person is in (the foreground one, first) and what floats on the app; the
        // app's other windows are only named (WindowScope): two Chrome windows never read as one.
        var scope = WindowScope.Split(all.Count, Enumerable.Range(0, all.Count).Where(i => all[i].Layer is not null).ToHashSet());
        var roots = scope.Walked.Select(i => all[i]).Where(f => f.Layer is null).ToList();
        var transient = scope.Walked.Select(i => all[i]).Where(f => f.Layer is not null).ToList();
        var otherWindows = WindowScope.Titles(scope.Named.Select(i => all[i].Node.Name));
        // Popped first: the transient windows, then the windows in order.
        for (var i = roots.Count - 1; i >= 0; i--) stack.Push(roots[i]);
        for (var i = transient.Count - 1; i >= 0; i--) stack.Push(transient[i]);
        var output = new List<ElementEntry<Uia.Node>>();
        var seen = 0;
        var cut = false;
        var innerNamed = 0;
        while (stack.Count > 0)
        {
            // A read for its text walks further and longer: the message list comes after the sidebar (ENG-5836).
            if (seen >= maxNodes * (withText ? 2 : 1) || output.Count >= limit * (withText ? 6 : 3) || clock.Elapsed.TotalSeconds > deadline * (withText ? 3 : 1))
            {
                cut = true;
                break;
            }
            var (n, dialog, inherited, _, above, isTab, inTitleBar) = stack.Pop();
            seen++;
            if (n.Password) continue;
            var role = isTab ? "tab" : n.Role;
            var layer = RoleMap.Layer(n.ControlType, n.Dialog, false) ?? inherited;
            // The terminal's output: the largest text control on the frame (Windows Terminal's
            // TermControl is a Text control, a console's a Document), read after the walk.
            if (isTerminal && n.TextAvailable && n.ControlType is RoleMap.Text or RoleMap.Document)
            {
                // Its top may be above the screen once it has scrollback: only its visible part is weighed.
                if (n.Rect is { } tf && TerminalText.Shown(tf[0], tf[1], tf[2], tf[3], mapping) is { } shown
                    && shown.Area > (terminal?.Area ?? 0) && n.Snapshot() is { } tsnap)
                    terminal = (n, tsnap, shown.Rect, ElementNaming.Path(above), shown.Area);
                continue;
            }
            if (RoleMap.Listed.Contains(role) && n.Rect is { } f && f[2] > 1 && f[3] > 1
                && mapping.ToShot(f[0], f[1]) is not null && mapping.RectToShot(f[0], f[1], f[2], f[3]) is { } r)
            {
                if (role == "statictext") text?.Add(n.Name, ElementNaming.Path(above));
                var name = n.Naming;
                if (name.Length == 0 && RoleMap.Actionable.Contains(role) && !RoleMap.TextRoles.Contains(role) && innerNamed < MaxInnerNames)
                {
                    innerNamed++;
                    name = InnerText(Uia.Children(n), 2);
                }
                var value = role == "statictext" ? null : ValueOf(n, role) is { } raw && ElementNaming.Capped(raw) is { Length: > 0 } c ? c : null;
                if ((name.Length > 0 || value is not null || RoleMap.PressRoles.Contains(role) || RoleMap.TextRoles.Contains(role))
                    && n.Snapshot() is { } snap)
                {
                    // A window's own title-bar buttons: `window_button`, so a plan uses the window.* kinds (ENG-5836).
                    var item = new ElementItem(RoleMap.ShownRole(role, inTitleBar), name, value, snap.Enabled, layer,
                        dialog.Length == 0 ? null : ElementNaming.Capped(dialog),
                        r.X + r.W / 2, r.Y + r.H / 2, r.W, r.H, ElementNaming.Path(above)) { Focused = n.Focused };
                    var snapshot = isTab ? snap with { Role = "tab" } : snap;
                    output.Add(new ElementEntry<Uia.Node>(item, RoleMap.Actionable.Contains(role), snapshot, n));
                }
            }
            if (RoleMap.TextRoles.Contains(role)) continue;
            var isDialog = n.Dialog || (n.ControlType == RoleMap.Window && n.Modal);
            var childDialog = isDialog ? n.Name : dialog;
            var own = RoleMap.PathRoles.Contains(role) ? ElementNaming.Capped(n.Name) : "";
            var below = own.Length == 0 ? above : [.. above, own];
            var kids = Uia.Children(n);
            if (n.ControlType == RoleMap.Tab)
            {
                var (kept, tabs) = TabsKept(kids);
                for (var i = kept.Count - 1; i >= 0; i--) stack.Push(new Frame(kept[i], childDialog, layer, false, below, tabs.Contains(i)));
            }
            else
            {
                for (var i = kids.Count - 1; i >= 0; i--) stack.Push(new Frame(kids[i], childDialog, layer, false, below, false, n.ControlType == RoleMap.TitleBar));
            }
        }
        if (terminal is { } term)
        {
            var (lines, linesCut) = Uia.TerminalEnd(term.Node.El) is { } end ? TerminalText.Tail(end.Text, end.Cut) : ([], false);
            var item = new ElementItem(TerminalText.Role, TerminalText.Name,
                TerminalText.LastLine(lines) is { } last ? ElementNaming.Capped(last) : null, true, null, null,
                term.Rect.X + term.Rect.W / 2, term.Rect.Y + term.Rect.H / 2, term.Rect.W, term.Rect.H, term.Path);
            // Listed first among what can't be acted on: it is what a terminal is read for.
            output.Insert(0, new ElementEntry<Uia.Node>(item, false, term.Snap, term.Node));
            if (withText) text = TerminalText.WithTerminal(lines, linesCut, text);
        }
        var (numbered, over) = ElementOrdering.Numbered(output, limit);
        return (numbered, over || cut, text, otherWindows);
    }
}
