using System.Text.Json;
using System.Text.Json.Nodes;
using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

/// <summary>The shared contract fixtures (src/main/__fixtures__/computer-contract), found from the test's folder up.</summary>
static class Fixtures
{
    public static string Path(string name)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = System.IO.Path.Combine(dir.FullName, "src", "main", "__fixtures__", "computer-contract", name);
            if (File.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new FileNotFoundException($"fixture {name} not found above {AppContext.BaseDirectory}");
    }

    public static JsonObject Load(string name) => JsonNode.Parse(File.ReadAllText(Path(name)))!.AsObject();
}

public class ContractShapeTests
{
    /// <summary>The JSON kind of a value, numbers as one kind.</summary>
    static string Kind(JsonNode? n) => n switch
    {
        null => "null",
        JsonObject => "object",
        JsonArray => "array",
        JsonValue v => v.GetValueKind() switch
        {
            JsonValueKind.String => "string",
            JsonValueKind.Number => "number",
            JsonValueKind.True or JsonValueKind.False => "bool",
            _ => "null",
        },
        _ => "?",
    };

    /// <summary>Every key of `expected` is in `actual` with the same kind (null matching anything nullable), recursively.
    /// Extra keys in `actual` are allowed only when listed.</summary>
    static void SameShape(JsonNode? expected, JsonNode? actual, string at, ISet<string> extras)
    {
        if (expected is null || actual is null) return;
        Assert.True(Kind(expected) == Kind(actual), $"{at}: fixture has {Kind(expected)}, helper sends {Kind(actual)}");
        if (expected is JsonObject eo && actual is JsonObject ao)
        {
            foreach (var (k, v) in eo)
            {
                Assert.True(ao.ContainsKey(k), $"{at}.{k} is missing");
                SameShape(v, ao[k], $"{at}.{k}", extras);
            }
            foreach (var (k, _) in ao) Assert.True(eo.ContainsKey(k) || extras.Contains($"{at}.{k}"), $"{at}.{k} is not in the contract");
        }
        if (expected is JsonArray ea && actual is JsonArray aa && ea.Count > 0)
            foreach (var item in aa) SameShape(ea[0], item, $"{at}[]", extras);
    }

    static readonly HashSet<string> HelperExtras = ["$.frame.capture", "$.frame.geometry"];

    static JsonObject Serialized(Dictionary<string, object?> d) => JsonNode.Parse(Json.Line(d))!.AsObject();

    static Dictionary<string, object?> ElementsOnlyAnswer()
    {
        var g = new DisplayGeometry(1, 0, 0, 1512, 982, 1);
        var result = Contract.Observe(Contract.App("Settings", "systemsettings.exe", 502));
        result["frame"] = Contract.Frame(43, 1, 1734450000.456, 1512, 982, g, true, null, null);
        var items = new[]
        {
            new ElementItem("searchfield", "Search", "", true, null, null, 120, 60, 180, 22, "Settings"),
            new ElementItem("row", "Sound", null, true, null, null, 120, 420, 200, 24, "Settings > Sidebar"),
            new ElementItem("checkbox", "Mute", "0", true, null, null, 860, 300, 40, 22, "Sound > Output"),
        };
        for (var i = 0; i < items.Length; i++) items[i].N = i + 1;
        result["elements"] = Contract.Elements("t43", false, "Settings", "systemsettings.exe", 502, items);
        result["pointer"] = Contract.Point(700, 500);
        result["stopped"] = null;
        return result;
    }

    [Fact]
    public void TheFocusedElementSaysSoAndNoOtherDoes()
    {
        var plain = new ElementItem("textarea", "Notes", null, true, null, null, 1, 1, 2, 2);
        Assert.False(plain.Json().ContainsKey("focused"));
        var focused = plain with { Focused = true };
        Assert.Equal(true, focused.Json()["focused"]);
    }

    [Fact]
    public void ElementsOnlyObserveMatchesTheFixture()
    {
        var fixture = Fixtures.Load("observe-elements-only.json");
        fixture.Remove("ok");
        var actual = Serialized(ElementsOnlyAnswer());
        SameShape(fixture, actual, "$", HelperExtras);
        // Every item key, in the same set as the fixture's.
        var fixtureItem = fixture["elements"]!["items"]![0]!.AsObject().Select(kv => kv.Key).OrderBy(k => k);
        var item = actual["elements"]!["items"]![0]!.AsObject().Select(kv => kv.Key).OrderBy(k => k);
        Assert.Equal(fixtureItem, item);
        Assert.False((bool)actual["elements"]!["items"]![0]!["secure"]!);
        Assert.Null(actual["frame"]!["jpeg_b64"]);
    }

    [Fact]
    public void FullObserveMatchesTheFixture()
    {
        var fixture = Fixtures.Load("observe.json");
        fixture.Remove("ok");
        var g = new DisplayGeometry(1, 0, 0, 2560, 1664, 2);
        var result = ElementsOnlyAnswer();
        result["frame"] = Contract.Frame(42, 3, 1734450000.123, 1280, 832, g, true, [600, 100, 200, 80], "/9j/");
        SameShape(fixture, Serialized(result), "$", HelperExtras);
        var geometry = Serialized(result)["frame"]!["geometry"]!.AsObject();
        Assert.Equal(["height_pt", "scale", "width_pt", "x", "y"], geometry.Select(kv => kv.Key).OrderBy(k => k));
    }

    [Fact]
    public void WindowObserveMatchesTheFixture()
    {
        var fixture = Fixtures.Load("observe-window.json");
        fixture.Remove("ok");
        var result = Contract.Observe(Contract.App("Settings", "systemsettings.exe", 502));
        result["frame"] = Contract.Frame(44, 3, 1734450000.789, 768, 560, new DisplayGeometry(1, 10, 20, 1024, 746, 1), true, null, "/9j/");
        result["stopped"] = null;
        SameShape(fixture, Serialized(result), "$", HelperExtras);
    }

    [Fact]
    public void TerminalObserveMatchesTheFixture()
    {
        // Contract v1.7: a terminal's output, one read-only element, and its last lines first.
        var fixture = Fixtures.Load("observe-terminal.json");
        fixture.Remove("ok");
        var result = Contract.Observe(Contract.App("Windows Terminal", "windowsterminal.exe", 662));
        result["frame"] = Contract.Frame(45, 1, 1734450001.5, 1512, 982, new DisplayGeometry(1, 0, 0, 1512, 982, 1), true, null, null);
        var (lines, cut) = TerminalText.Tail("PS> type card.txt\r\nname: Ada Lovelace\r\ncompany: Acme\r\nPS>", bufferCut: true);
        var other = new ReadText();
        other.Add("Windows PowerShell", "");
        var items = new[]
        {
            new ElementItem(TerminalText.Role, TerminalText.Name, TerminalText.LastLine(lines), true, null, null, 756, 500, 1490, 900, "Windows PowerShell"),
            new ElementItem("statictext", "Windows PowerShell", null, true, null, null, 756, 12, 400, 16, ""),
        };
        for (var i = 0; i < items.Length; i++) items[i].N = i + 1;
        result["elements"] = Contract.Elements("t45", false, "Windows Terminal", "windowsterminal.exe", 662, items, TerminalText.WithTerminal(lines, cut, other));
        result["pointer"] = Contract.Point(700, 500);
        result["stopped"] = null;
        var actual = Serialized(result);
        SameShape(fixture, actual, "$", HelperExtras);
        Assert.Equal("terminal", (string)actual["elements"]!["items"]![0]!["role"]!);
        Assert.Equal("terminal", (string)actual["elements"]!["text"]!["lines"]![0]!["path"]!);
        Assert.True((bool)actual["elements"]!["text"]!["cut"]!);
    }

    [Fact]
    public void HeldFrameAndTextLines()
    {
        var held = Serialized(Contract.Held("mask_scan_incomplete", 1734450000.0));
        Assert.Equal("mask_scan_incomplete", (string)held["reason"]!);
        var text = new ReadText();
        text.Add("Hello", "Notepad");
        var e = Serialized(Contract.Elements("t1", false, "Notepad", "notepad.exe", 1, [], text));
        Assert.Equal("Hello", (string)e["text"]!["lines"]![0]!["text"]!);
        Assert.False((bool)e["text"]!["cut"]!);
    }

    [Fact]
    public void OtherWindowsAreNamedOnlyWhenThereAreAny()
    {
        // Contract v1.7 (observe-other-windows.json): the app's other windows, by title.
        var e = Serialized(Contract.Elements("t1", false, "Google Chrome", "chrome.exe", 1, [], null, ["Signup form - Google Chrome"]));
        Assert.Equal("Signup form - Google Chrome", (string)e["other_windows"]![0]!);
        Assert.Null(Serialized(Contract.Elements("t1", false, "Notepad", "notepad.exe", 1, []))["other_windows"]);
        Assert.Null(Serialized(Contract.Elements("t1", false, "Notepad", "notepad.exe", 1, [], null, []))["other_windows"]);
    }

    [Fact]
    public void HealthzDisplaysShape()
    {
        var fixture = Fixtures.Load("healthz.json")["displays"]![0]!.AsObject();
        var display = new DisplayGeometry(1, 0, 0, 1920, 1080, 1.25);
        var d = Serialized(new Dictionary<string, object?>
        {
            ["id"] = display.Id, ["x"] = display.X, ["y"] = display.Y, ["width_pt"] = display.WidthPt,
            ["height_pt"] = display.HeightPt, ["scale"] = display.Scale, ["main"] = true,
        });
        SameShape(fixture, d, "$", new HashSet<string>());
    }
}

public class RoleMapTests
{
    [Fact]
    public void EveryControlTypeHasARole()
    {
        foreach (var ct in RoleMap.AllControlTypes) Assert.NotEqual("unknown", RoleMap.Role(ct));
        Assert.Equal("unknown", RoleMap.Role(49999));
    }

    [Fact]
    public void TitleBarButtonsAreWindowButtons()
    {
        Assert.Equal("window_button", RoleMap.ShownRole("button", true));
        Assert.Equal("button", RoleMap.ShownRole("button", false));
        Assert.Equal("statictext", RoleMap.ShownRole("statictext", true));
    }

    [Theory]
    [InlineData(RoleMap.Button, "button")]
    [InlineData(RoleMap.SplitButton, "menubutton")]
    [InlineData(RoleMap.CheckBox, "checkbox")]
    [InlineData(RoleMap.RadioButton, "radiobutton")]
    [InlineData(RoleMap.ComboBox, "popupbutton")]
    [InlineData(RoleMap.Edit, "textfield")]
    [InlineData(RoleMap.Document, "webarea")]
    [InlineData(RoleMap.Hyperlink, "link")]
    [InlineData(RoleMap.MenuItem, "menuitem")]
    [InlineData(RoleMap.TabItem, "tab")]
    [InlineData(RoleMap.ListItem, "row")]
    [InlineData(RoleMap.TreeItem, "row")]
    [InlineData(RoleMap.DataItem, "cell")]
    [InlineData(RoleMap.Text, "statictext")]
    [InlineData(RoleMap.Image, "image")]
    [InlineData(RoleMap.Slider, "slider")]
    [InlineData(RoleMap.Spinner, "incrementor")]
    [InlineData(RoleMap.Window, "window")]
    [InlineData(RoleMap.Group, "group")]
    [InlineData(RoleMap.Pane, "group")]
    [InlineData(RoleMap.ToolBar, "toolbar")]
    [InlineData(RoleMap.Tab, "tabgroup")]
    [InlineData(RoleMap.Tree, "outline")]
    [InlineData(RoleMap.List, "list")]
    [InlineData(RoleMap.DataGrid, "table")]
    [InlineData(RoleMap.Table, "table")]
    [InlineData(RoleMap.Menu, "menu")]
    [InlineData(RoleMap.MenuBar, "menubar")]
    [InlineData(RoleMap.HeaderItem, "button")]
    public void MapsToTheMacVocabulary(int controlType, string role) => Assert.Equal(role, RoleMap.Role(controlType));

    [Fact]
    public void HintsDecideFieldsAndMenus()
    {
        Assert.Equal("searchfield", RoleMap.Role(RoleMap.Edit, new RoleMap.Hints(Search: true)));
        Assert.Equal("combobox", RoleMap.Role(RoleMap.ComboBox, new RoleMap.Hints(ValueWritable: true)));
        Assert.Equal("textarea", RoleMap.Role(RoleMap.Document, new RoleMap.Hints(ValueWritable: true)));
        Assert.Equal("menubutton", RoleMap.Role(RoleMap.Button, new RoleMap.Hints(Expandable: true)));
        Assert.True(RoleMap.LooksLikeSearch("", "SearchBox"));
        Assert.False(RoleMap.LooksLikeSearch("Name", "nameField"));
    }

    [Fact]
    public void RoleSetsMatchTheMacHelper()
    {
        // The server reads these as text fields (cowork-server voice_tools TEXT_ROLES).
        Assert.Subset(new HashSet<string> { "textfield", "searchfield", "textarea", "combobox", "securetextfield" }, new HashSet<string>(RoleMap.TextRoles));
        Assert.Contains("statictext", RoleMap.Listed);
        Assert.Contains("tab", RoleMap.PressRoles);
        Assert.DoesNotContain("statictext", RoleMap.Actionable);
        Assert.Contains("webarea", RoleMap.PathRoles);
        Assert.DoesNotContain("button", RoleMap.PathRoles);
    }

    [Fact]
    public void Layers()
    {
        Assert.Equal("menu", RoleMap.Layer(RoleMap.Menu, false, false));
        Assert.Equal("dialog", RoleMap.Layer(RoleMap.Window, false, true));
        Assert.Equal("dialog", RoleMap.Layer(RoleMap.Pane, true, false));
        Assert.Null(RoleMap.Layer(RoleMap.Window, false, false));
    }
}
