using System.Runtime.InteropServices;
using Cowork.ComputerCore;
using Interop.UIAutomationClient;

namespace CoworkComputerHelper;

/// <summary>
/// UI Automation (the COM client, UIA3) as the helper uses it: one automation
/// object, one cache request so a walk reads each element's properties in one
/// round trip (the Swift helper's batch read), and the control patterns acts use.
/// Every call can fail when the element goes away; callers treat that as gone.
/// </summary>
static class Uia
{
    // UIA_*PropertyId
    public const int RuntimeId = 30000, BoundingRectangle = 30001, ProcessId = 30002, ControlType = 30003,
        Name = 30005, HasKeyboardFocus = 30008, IsEnabled = 30010, AutomationId = 30011, ClassName = 30012,
        HelpText = 30013, IsPassword = 30019, NativeWindowHandle = 30020, IsOffscreen = 30022,
        IsExpandCollapseAvailable = 30028, IsInvokeAvailable = 30031, IsScrollItemAvailable = 30035,
        IsSelectionItemAvailable = 30036, IsTextAvailable = 30040, IsToggleAvailable = 30041, IsValueAvailable = 30043,
        ValueValue = 30045, ValueIsReadOnly = 30046, ExpandCollapseState = 30070, WindowIsModal = 30077,
        SelectionItemIsSelected = 30079, ToggleToggleState = 30086, IsDialog = 30174;

    // UIA_*PatternId
    public const int InvokePattern = 10000, ValuePattern = 10002, ExpandCollapsePattern = 10005,
        SelectionItemPattern = 10010, TextPattern = 10014, TogglePattern = 10015, ScrollItemPattern = 10017;

    static readonly int[] WalkProperties =
    [
        BoundingRectangle, ProcessId, ControlType, Name, HasKeyboardFocus, IsEnabled, AutomationId, ClassName, HelpText,
        IsPassword, IsOffscreen, IsExpandCollapseAvailable, IsInvokeAvailable, IsScrollItemAvailable,
        IsSelectionItemAvailable, IsTextAvailable, IsToggleAvailable, IsValueAvailable, ValueValue, ValueIsReadOnly,
        WindowIsModal, SelectionItemIsSelected, ToggleToggleState, IsDialog,
    ];

    static readonly Lazy<IUIAutomation> Lazy = new(() => (IUIAutomation)new CUIAutomation8(), LazyThreadSafetyMode.ExecutionAndPublication);
    public static IUIAutomation A => Lazy.Value;

    static IUIAutomationCacheRequest? cache;
    public static IUIAutomationCacheRequest Cache
    {
        get
        {
            if (cache is not null) return cache;
            var c = A.CreateCacheRequest();
            foreach (var p in WalkProperties)
            {
                try { c.AddProperty(p); } catch (COMException) { /* IsDialog is Windows 10 1809+ */ }
            }
            c.TreeScope = TreeScope.TreeScope_Element;
            c.AutomationElementMode = AutomationElementMode.AutomationElementMode_Full;
            return cache = c;
        }
    }

    public static IUIAutomationCondition ControlView => A.ControlViewCondition;

    /// <summary>One element's cached properties, read once.</summary>
    public sealed class Node
    {
        public required IUIAutomationElement El { get; init; }
        public int ControlType { get; init; }
        public string Name { get; init; } = "";
        public string AutomationId { get; init; } = "";
        public string HelpText { get; init; } = "";
        public string ClassName { get; init; } = "";
        public double[]? Rect { get; init; }
        public bool Enabled { get; init; } = true;
        public bool Password { get; init; }
        public bool Offscreen { get; init; }
        public bool Focused { get; init; }
        public int Pid { get; init; }
        public bool ValueAvailable { get; init; }
        public string? Value { get; init; }
        public bool ValueReadOnly { get; init; } = true;
        public bool InvokeAvailable { get; init; }
        public bool ToggleAvailable { get; init; }
        public int? ToggleState { get; init; }
        public bool SelectionItemAvailable { get; init; }
        public bool Selected { get; init; }
        public bool ExpandAvailable { get; init; }
        public bool TextAvailable { get; init; }
        public bool ScrollItemAvailable { get; init; }
        public bool Dialog { get; init; }
        public bool Modal { get; init; }

        public RoleMap.Hints Hints => new(
            Search: RoleMap.LooksLikeSearch(Name, AutomationId, HelpText),
            ValueWritable: ValueAvailable && !ValueReadOnly,
            Expandable: ExpandAvailable);

        public string Role => RoleMap.Role(ControlType, Hints);
        public bool IsText => RoleMap.TextRoles.Contains(Role);

        /// <summary>What it is called: its name, its help text, its automation id.</summary>
        public string Naming => ElementNaming.Name(Name, "", HelpText, AutomationId);

        public ElementSnapshot? Snapshot() =>
            Rect is { Length: 4 } r ? new ElementSnapshot(Role, Naming, [r[0], r[1], r[2], r[3]], Enabled, Pid) : null;
    }

    static object? P(IUIAutomationElement el, int id)
    {
        try
        {
            var v = el.GetCachedPropertyValue(id);
            // A property the provider doesn't support reads as a special IUnknown: no value.
            return v is null || Marshal.IsComObject(v) ? null : v;
        }
        catch (Exception) { return null; }
    }

    static string S(IUIAutomationElement el, int id) => P(el, id) as string ?? "";
    static bool B(IUIAutomationElement el, int id, bool fallback = false) => P(el, id) is bool b ? b : fallback;

    public static Node Read(IUIAutomationElement el)
    {
        var rect = P(el, BoundingRectangle) as double[];
        var valueAvailable = B(el, IsValueAvailable);
        return new Node
        {
            El = el,
            ControlType = P(el, ControlType) is int ct ? ct : 0,
            Name = S(el, Name),
            AutomationId = S(el, AutomationId),
            HelpText = S(el, HelpText),
            ClassName = S(el, ClassName),
            Rect = rect is { Length: 4 } && rect[2] > 0 && rect[3] > 0 && double.IsFinite(rect[0]) ? rect : null,
            Enabled = B(el, IsEnabled, true),
            Password = B(el, IsPassword),
            Offscreen = B(el, IsOffscreen),
            Focused = B(el, HasKeyboardFocus),
            Pid = P(el, ProcessId) is int pid ? pid : 0,
            ValueAvailable = valueAvailable,
            Value = valueAvailable ? P(el, ValueValue) as string : null,
            ValueReadOnly = B(el, ValueIsReadOnly, true),
            InvokeAvailable = B(el, IsInvokeAvailable),
            ToggleAvailable = B(el, IsToggleAvailable),
            ToggleState = P(el, ToggleToggleState) is int ts ? ts : null,
            SelectionItemAvailable = B(el, IsSelectionItemAvailable),
            Selected = B(el, SelectionItemIsSelected),
            ExpandAvailable = B(el, IsExpandCollapseAvailable),
            TextAvailable = B(el, IsTextAvailable),
            ScrollItemAvailable = B(el, IsScrollItemAvailable),
            Dialog = B(el, IsDialog),
            Modal = B(el, WindowIsModal),
        };
    }

    public static Node? FromHandle(IntPtr hwnd)
    {
        try { return Read(A.ElementFromHandleBuildCache(hwnd, Cache)); } catch (Exception) { return null; }
    }

    /// <summary>The control-view children, each with its properties cached.</summary>
    public static List<Node> Children(Node n)
    {
        var output = new List<Node>();
        try
        {
            var arr = n.El.FindAllBuildCache(TreeScope.TreeScope_Children, ControlView, Cache);
            if (arr is null) return output;
            for (var i = 0; i < arr.Length; i++) output.Add(Read(arr.GetElement(i)));
        }
        catch (Exception) { }
        return output;
    }

    /// <summary>The element read again, now; null when it is gone.</summary>
    public static Node? Refresh(IUIAutomationElement el)
    {
        try { return Read(el.BuildUpdatedCache(Cache)); } catch (Exception) { return null; }
    }

    static T? Pattern<T>(IUIAutomationElement el, int id) where T : class
    {
        try { return el.GetCurrentPattern(id) as T; } catch (Exception) { return null; }
    }

    public static bool Focus(IUIAutomationElement el)
    {
        try { el.SetFocus(); return true; } catch (Exception) { return false; }
    }

    public static bool Invoke(IUIAutomationElement el)
    {
        try { var p = Pattern<IUIAutomationInvokePattern>(el, InvokePattern); if (p is null) return false; p.Invoke(); return true; }
        catch (Exception) { return false; }
    }

    public static bool Toggle(IUIAutomationElement el)
    {
        try { var p = Pattern<IUIAutomationTogglePattern>(el, TogglePattern); if (p is null) return false; p.Toggle(); return true; }
        catch (Exception) { return false; }
    }

    public static bool Select(IUIAutomationElement el)
    {
        try { var p = Pattern<IUIAutomationSelectionItemPattern>(el, SelectionItemPattern); if (p is null) return false; p.Select(); return true; }
        catch (Exception) { return false; }
    }

    public static bool ExpandOrCollapse(IUIAutomationElement el)
    {
        try
        {
            var p = Pattern<IUIAutomationExpandCollapsePattern>(el, ExpandCollapsePattern);
            if (p is null) return false;
            if (p.CurrentExpandCollapseState == Interop.UIAutomationClient.ExpandCollapseState.ExpandCollapseState_Expanded) p.Collapse();
            else p.Expand();
            return true;
        }
        catch (Exception) { return false; }
    }

    public static void ScrollIntoView(IUIAutomationElement el)
    {
        try { Pattern<IUIAutomationScrollItemPattern>(el, ScrollItemPattern)?.ScrollIntoView(); } catch (Exception) { }
    }

    /// <summary>The field's value: its Value pattern, else its text (an editable document).</summary>
    public static string? CurrentText(IUIAutomationElement el)
    {
        try
        {
            if (Pattern<IUIAutomationValuePattern>(el, ValuePattern) is { } v) return v.CurrentValue;
            if (Pattern<IUIAutomationTextPattern>(el, TextPattern) is { } t) return t.DocumentRange.GetText(20_000);
        }
        catch (Exception) { }
        return null;
    }

    /// <summary>The selected text of a field with a Text pattern; null without one.</summary>
    /// <summary>A terminal's output, from its end (contract v1.7): up to the end of what shows
    /// (the last visible range), else the document's end, TerminalText.ReadLines lines back.
    /// Null when the control has no text pattern.</summary>
    public static (string Text, bool Cut)? TerminalEnd(IUIAutomationElement el)
    {
        try
        {
            if (Pattern<IUIAutomationTextPattern>(el, TextPattern) is not { } t) return null;
            var doc = t.DocumentRange;
            IUIAutomationTextRange end = doc;
            try
            {
                var visible = t.GetVisibleRanges();
                if (visible is not null && visible.Length > 0) end = visible.GetElement(visible.Length - 1);
            }
            catch (COMException) { /* the document's end, then */ }
            var range = doc.Clone();
            range.MoveEndpointByRange(TextPatternRangeEndpoint.TextPatternRangeEndpoint_End, end, TextPatternRangeEndpoint.TextPatternRangeEndpoint_End);
            range.MoveEndpointByRange(TextPatternRangeEndpoint.TextPatternRangeEndpoint_Start, end, TextPatternRangeEndpoint.TextPatternRangeEndpoint_End);
            var moved = range.MoveEndpointByUnit(TextPatternRangeEndpoint.TextPatternRangeEndpoint_Start, TextUnit.TextUnit_Line, -TerminalText.ReadLines);
            var text = range.GetText(TerminalText.ReadChars) ?? "";
            // Moved the whole way back: there is more before; a read cut at ReadChars ends mid-buffer too.
            return (text, moved <= -TerminalText.ReadLines || text.Length >= TerminalText.ReadChars);
        }
        catch (COMException) { return null; }
        catch (InvalidCastException) { return null; }
    }

    public static string? SelectedText(IUIAutomationElement el)
    {
        try
        {
            if (Pattern<IUIAutomationTextPattern>(el, TextPattern) is not { } t) return null;
            var ranges = t.GetSelection();
            if (ranges is null || ranges.Length == 0) return "";
            return ranges.GetElement(0).GetText(20_000);
        }
        catch (Exception) { return null; }
    }

    public static bool CanSetValue(IUIAutomationElement el)
    {
        try { return Pattern<IUIAutomationValuePattern>(el, ValuePattern) is { } v && v.CurrentIsReadOnly == 0; }
        catch (Exception) { return false; }
    }

    public static bool SetValue(IUIAutomationElement el, string value)
    {
        try { var p = Pattern<IUIAutomationValuePattern>(el, ValuePattern); if (p is null) return false; p.SetValue(value); return true; }
        catch (Exception) { return false; }
    }

    /// <summary>Password fields under `root`, as x, y, w, h. Null when the search failed.</summary>
    public static List<double[]>? PasswordRects(IUIAutomationElement root)
    {
        try
        {
            var cond = A.CreatePropertyCondition(IsPassword, true);
            var arr = root.FindAllBuildCache(TreeScope.TreeScope_Subtree, cond, Cache);
            var output = new List<double[]>();
            if (arr is null) return output;
            for (var i = 0; i < arr.Length; i++)
            {
                var n = Read(arr.GetElement(i));
                if (n.Rect is { } r && !n.Offscreen) output.Add(r);
            }
            return output;
        }
        catch (Exception) { return null; }
    }

    /// <summary>Whether a page's tree is there yet: any document under the window.</summary>
    public static bool HasDocument(IUIAutomationElement root)
    {
        try
        {
            var cond = A.CreatePropertyCondition(ControlType, RoleMap.Document);
            return root.FindFirst(TreeScope.TreeScope_Descendants, cond) is not null;
        }
        catch (Exception) { return false; }
    }
}
