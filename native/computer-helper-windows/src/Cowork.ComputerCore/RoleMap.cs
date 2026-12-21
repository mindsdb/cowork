namespace Cowork.ComputerCore;

/// <summary>
/// UI Automation control types in the contract's role vocabulary, the one the
/// Mac helper sends (the lowercased AX role without "AX": button, textfield,
/// searchfield, textarea, combobox, popupbutton, checkbox, radiobutton,
/// menuitem, menubutton, link, tab, row, cell, statictext, image, slider,
/// incrementor), so the server's ranking and the clients' role maps work
/// unchanged. Containers map to the Mac's container roles (group, toolbar,
/// tabgroup, outline, list, table, window, webarea...), which are never listed
/// but name an item's path.
/// </summary>
public static class RoleMap
{
    // UIA_*ControlTypeId
    public const int Button = 50000, Calendar = 50001, CheckBox = 50002, ComboBox = 50003, Edit = 50004,
        Hyperlink = 50005, Image = 50006, ListItem = 50007, List = 50008, Menu = 50009, MenuBar = 50010,
        MenuItem = 50011, ProgressBar = 50012, RadioButton = 50013, ScrollBar = 50014, Slider = 50015,
        Spinner = 50016, StatusBar = 50017, Tab = 50018, TabItem = 50019, Text = 50020, ToolBar = 50021,
        ToolTip = 50022, Tree = 50023, TreeItem = 50024, Custom = 50025, Group = 50026, Thumb = 50027,
        DataGrid = 50028, DataItem = 50029, Document = 50030, SplitButton = 50031, Window = 50032,
        Pane = 50033, Header = 50034, HeaderItem = 50035, Table = 50036, TitleBar = 50037,
        Separator = 50038, SemanticZoom = 50039, AppBar = 50040;

    public static readonly IReadOnlyList<int> AllControlTypes = Enumerable.Range(50000, 41).ToList();

    /// The role the table shows: a button in a window's title bar (close, minimize, maximize) is
    /// `window_button`, as on a Mac, so a plan moves windows with the window.* kinds, never by these.
    public static string ShownRole(string role, bool inTitleBar) => inTitleBar && role == "button" ? "window_button" : role;

    /// <summary>What else decides a role: a field that searches, a value that can be written.</summary>
    public sealed record Hints(bool Search = false, bool ValueWritable = false, bool InTabStrip = false, bool Expandable = false);

    /// <summary>The contract role for a control type.</summary>
    public static string Role(int controlType, Hints? hints = null)
    {
        var h = hints ?? new Hints();
        return controlType switch
        {
            Button => h.Expandable ? "menubutton" : "button",
            SplitButton => "menubutton",
            CheckBox => "checkbox",
            RadioButton => "radiobutton",
            ComboBox => h.ValueWritable ? "combobox" : "popupbutton",
            Edit => h.Search ? "searchfield" : "textfield",
            // An editable document is a text area; a web page's is its web area.
            Document => h.ValueWritable ? "textarea" : "webarea",
            Hyperlink => "link",
            MenuItem => "menuitem",
            TabItem => "tab",
            ListItem => "row",
            TreeItem => "row",
            DataItem => "cell",
            HeaderItem => "button",
            Text => "statictext",
            Image => "image",
            Slider => "slider",
            Spinner => "incrementor",
            Window => "window",
            Pane => "group",
            Group => "group",
            Custom => "group",
            SemanticZoom => "group",
            Calendar => "group",
            ToolBar => "toolbar",
            AppBar => "toolbar",
            StatusBar => "group",
            Tab => "tabgroup",
            Tree => "outline",
            List => "list",
            DataGrid => "table",
            Table => "table",
            Header => "group",
            Menu => "menu",
            MenuBar => "menubar",
            ProgressBar => "progressindicator",
            ScrollBar => "scrollbar",
            Thumb => "valueindicator",
            TitleBar => "titlebar",
            Separator => "splitter",
            ToolTip => "help",
            _ => "unknown",
        };
    }

    /// <summary>Text roles: focused, not pressed; typed into.</summary>
    public static readonly IReadOnlySet<string> TextRoles = new HashSet<string> { "textfield", "textarea", "searchfield", "combobox" };

    /// <summary>Roles pressed by el_press.</summary>
    public static readonly IReadOnlySet<string> PressRoles = new HashSet<string>
    {
        "button", "checkbox", "radiobutton", "menuitem", "menubutton", "popupbutton", "link", "tab",
    };

    /// <summary>Roles the table lists (the Swift helper's ElementReader.roles).</summary>
    public static readonly IReadOnlySet<string> Listed = new HashSet<string>(
        TextRoles.Concat(PressRoles).Concat(["statictext", "cell", "row", "image", "slider", "incrementor"]));

    /// <summary>Roles that act (the Swift helper's ElementReader.actionable).</summary>
    public static readonly IReadOnlySet<string> Actionable = new HashSet<string>(
        TextRoles.Concat(PressRoles).Concat(["cell", "row", "slider"]));

    /// <summary>Containers whose names say where an element sits (contract v1.1 `path`).</summary>
    public static readonly IReadOnlySet<string> PathRoles = new HashSet<string>
    {
        "window", "dialog", "group", "tabgroup", "toolbar", "outline", "list", "table", "webarea",
    };

    /// <summary>Containers that open on top for a moment: what sits in them is listed first.</summary>
    public static string? Layer(int controlType, bool isDialog, bool isModal) => controlType switch
    {
        Menu => "menu",
        Window when isDialog || isModal => "dialog",
        _ when isDialog => "dialog",
        _ => null,
    };

    /// <summary>A field searches when its name, help or automation id says so.</summary>
    public static bool LooksLikeSearch(params string[] words) =>
        words.Any(w => w.Contains("search", StringComparison.OrdinalIgnoreCase));
}
