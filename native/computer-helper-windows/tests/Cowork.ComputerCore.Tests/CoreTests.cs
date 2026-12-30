// Ported from native/computer-helper/Tests/ComputerCoreTests (the Swift helper's tests),
// plus the Windows-only rules: cmd as Ctrl, Windows' refused chords, the hotkey bits,
// the polled stop controls and the UIA role map.
using System.Text.Json.Nodes;
using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

public class MappingTests
{
    readonly DisplayGeometry display = new(1, 0, 0, 1512, 982, 2);

    [Fact]
    public void FrameSizeCapsTheLongEdge()
    {
        Assert.Equal((1280, 831), Mapping.FrameSize(1512, 982, 2, 1280));
        // Windows displays are in pixels already: scale 1.
        Assert.Equal((1280, 720), Mapping.FrameSize(2560, 1440, 1, 1280));
        Assert.Equal((800, 600), Mapping.FrameSize(800, 600, 1, 1280));
    }

    [Fact]
    public void ContractFormula()
    {
        var m = new Mapping(1280, 832, display);
        var p = m.ToGlobal(640, 400);
        Assert.Equal(Math.Round(640.5 * 1512 / 1280 * 10, MidpointRounding.AwayFromZero) / 10, p.X);
        Assert.Equal(Math.Round(400.5 * 982 / 832 * 10, MidpointRounding.AwayFromZero) / 10, p.Y);
    }

    [Fact]
    public void SecondaryDisplayOffsets()
    {
        var m = new Mapping(1000, 500, new DisplayGeometry(2, -1000, 100, 1000, 500, 1));
        var p = m.ToGlobal(0, 0);
        Assert.Equal(-999.5, p.X);
        Assert.Equal(100.5, p.Y);
        Assert.Equal((0, 0), m.ToShot(-999.5, 100.5));
        Assert.Null(m.ToShot(5, 5));
    }

    [Fact]
    public void RoundTripsEveryElementCentre()
    {
        // What observe lists (frame pixels) and act gets back (global) must land on the same pixel.
        var g = new DisplayGeometry(2, 1920, -200, 2560, 1440, 1.5);
        var (w, h) = Mapping.FrameSize(g.WidthPt, g.HeightPt, 1, 1280);
        var m = new Mapping(w, h, g);
        for (var x = 0; x < w; x += 37)
            for (var y = 0; y < h; y += 41)
            {
                var gp = m.ToGlobal(x, y);
                Assert.Equal((x, y), m.ToShot(gp.X, gp.Y));
            }
    }

    [Fact]
    public void OutOfBoundsIsRejectedNotClamped()
    {
        var m = new Mapping(1280, 832, display);
        Assert.True(m.OnFrame(0, 0));
        Assert.False(m.OnFrame(1280, 10));
        Assert.False(m.OnFrame(-1, 10));
    }

    [Fact]
    public void RectToShotClips()
    {
        var m = new Mapping(100, 100, new DisplayGeometry(1, 0, 0, 200, 200, 1));
        Assert.Equal((5, 5, 10, 10), m.RectToShot(10, 10, 20, 20));
        Assert.Equal((0, 0, 5, 5), m.RectToShot(-10, -10, 20, 20));
        Assert.Null(m.RectToShot(300, 300, 10, 10));
    }
}

public class EventPlanTests
{
    [Fact]
    public void ScrollLines()
    {
        Assert.Equal(10, EventPlanner.Lines(-400));
        Assert.Equal(-10, EventPlanner.Lines(400));
        Assert.Equal(-1, EventPlanner.Lines(5));
        Assert.Equal(1, EventPlanner.Lines(-5));
        Assert.Equal(0, EventPlanner.Lines(0));
    }

    [Fact]
    public void WheelDataScrollsTheWayTheMacDoes()
    {
        var down = EventPlanner.Plan(new Command.Scroll(1, 1, 0, 400))[1];
        Assert.Equal((-1200, 0), EventPlanner.WheelData(down));
        var right = EventPlanner.Plan(new Command.Scroll(1, 1, 400, 0))[1];
        Assert.Equal((0, 1200), EventPlanner.WheelData(right));
    }

    [Fact]
    public void TypeChunksOfTwentyUnitsNeverSplitACharacter()
    {
        var text = new string('a', 19) + "😀" + "b";
        var chunks = EventPlanner.Chunks(text);
        Assert.Equal(2, chunks.Count);
        Assert.Equal(19, chunks[0].Length);
        Assert.Equal("😀b", chunks[1]);
        Assert.Equal([20, 20, 5], EventPlanner.Chunks(new string('x', 45)).Select(c => c.Length));
        Assert.All(EventPlanner.Chunks(string.Concat(Enumerable.Repeat("😀", 30))), c => Assert.False(char.IsHighSurrogate(c[^1])));
    }

    [Fact]
    public void ClickPlansDownUpPerCount()
    {
        var evs = EventPlanner.Plan(new Command.Click(10, 20, MouseButton.Right, 2));
        Assert.Equal([OSEvent.EventKind.MouseMove, OSEvent.EventKind.MouseDown, OSEvent.EventKind.MouseUp, OSEvent.EventKind.MouseDown, OSEvent.EventKind.MouseUp], evs.Select(e => e.Kind));
        Assert.Equal(2, evs[3].ClickState);
        Assert.Equal(MouseButton.Right, evs[1].Button);
    }

    [Fact]
    public void DragHasEightSteps()
    {
        var evs = EventPlanner.Plan(new Command.Drag(0, 0, 80, 80));
        Assert.Equal(8, evs.Count(e => e.Kind == OSEvent.EventKind.MouseDrag));
        Assert.Equal(OSEvent.EventKind.MouseUp, evs[^1].Kind);
        Assert.Equal(80, evs[^1].X);
    }

    [Fact]
    public void PressHoldsModifiersAroundTheKeyAndCmdIsCtrl()
    {
        var evs = EventPlanner.Plan(new Command.Press(["cmd", "shift", "t"]));
        Assert.Equal(6, evs.Count);
        Assert.Equal(["ctrl", "shift", "t", "t", "shift", "ctrl"], evs.Select(e => e.Key!));
        Assert.Equal(Keys.Flags(["ctrl", "shift"]), evs[2].Flags);
        Assert.Equal(0UL, evs[^1].Flags);
    }

    [Fact]
    public void FnIsNeverPostedAndCmdWithCtrlIsOneKey()
    {
        Assert.Equal(["ctrl", "c", "c", "ctrl"], EventPlanner.Plan(new Command.Press(["fn", "cmd", "ctrl", "c"])).Select(e => e.Key!));
    }

    [Fact]
    public void HeldInputReleasesButtonThenKeys()
    {
        var held = new HeldInput();
        held.Note(new OSEvent(OSEvent.EventKind.KeyDown, Key: "shift"));
        held.Note(new OSEvent(OSEvent.EventKind.KeyDown, Key: "ctrl"));
        held.Note(new OSEvent(OSEvent.EventKind.MouseDown, 5, 6));
        var evs = held.ReleaseAll();
        Assert.Equal([OSEvent.EventKind.MouseUp, OSEvent.EventKind.KeyUp, OSEvent.EventKind.KeyUp], evs.Select(e => e.Kind));
        Assert.Equal("ctrl", evs[1].Key);
        Assert.Equal(5, evs[0].X);
        Assert.True(held.IsEmpty);
    }
}

public class CommandTests
{
    static Command D(string json) => Command.Decode(JsonNode.Parse(json)!.AsObject());

    [Fact]
    public void DecodesEveryOp()
    {
        Assert.Equal(new Command.Click(1, 2, MouseButton.Left, 1), D("""{"op":"click","x":1,"y":2}"""));
        Assert.Equal(new Command.Press(["cmd", "alt", "q"]), D("""{"op":"press","keys":["Command","opt","q"]}"""));
        Assert.Equal(new Command.ElType(3, "hi"), D("""{"op":"el_type","n":3,"text":"hi"}"""));
        Assert.Equal(new Command.ElSet(4, "Lighthouse"), D("""{"op":"el_set","n":4,"text":"Lighthouse"}"""));
        Assert.Equal(new Command.Wait(300), D("""{"op":"wait","ms":300}"""));
        Assert.Equal(new Command.Move(5, 5), D("""{"op":"move","x":5,"y":5}"""));
        Assert.Equal(new Command.Drag(1, 2, 3, 4), D("""{"op":"drag","x1":1,"y1":2,"x2":3,"y2":4}"""));
        Assert.Equal(new Command.Scroll(1, 2, 0, -400), D("""{"op":"scroll","x":1,"y":2,"dx":0,"dy":-400}"""));
        Assert.Equal(new Command.Type("hello"), D("""{"op":"type","text":"hello"}"""));
        Assert.Equal(new Command.Open("Notepad"), D("""{"op":"open","target":"Notepad"}"""));
        Assert.Equal(new Command.ElPress(1), D("""{"op":"el_press","n":1}"""));
        Assert.Equal(new Command.ElFocus(2), D("""{"op":"el_focus","n":2}"""));
        Assert.Equal(new Command.Click(1, 2, MouseButton.Middle, 3), D("""{"op":"click","x":1,"y":2,"button":"middle","count":3}"""));
    }

    [Fact]
    public void DecodesTheSharedActFixture()
    {
        var act = JsonNode.Parse(File.ReadAllText(Fixtures.Path("act-request.json")))!.AsObject();
        foreach (var c in act["commands"]!.AsArray()) Command.Decode(c!.AsObject());
    }

    [Theory]
    [InlineData("""{"op":"click","x":1,"y":2,"count":4}""", "count must be 1 to 3")]
    [InlineData("""{"op":"click","x":1,"y":2,"button":"side"}""", "button must be left, right or middle")]
    [InlineData("""{"op":"click","x":"1","y":2}""", "x must be a number")]
    [InlineData("""{"op":"click","x":true,"y":2}""", "x must be a number")]
    [InlineData("""{"op":"scroll","x":1,"y":2,"dx":0.5,"dy":1}""", "dx must be an integer")]
    [InlineData("""{"op":"wait","ms":10001}""", "ms must be 0 to 10000")]
    [InlineData("""{"op":"wait","ms":-1}""", "ms must be 0 to 10000")]
    [InlineData("""{"op":"press","keys":["hyper"]}""", "unknown key hyper")]
    [InlineData("""{"op":"press","keys":[]}""", "keys must be a list of 1 to 6 key names")]
    [InlineData("""{"op":"press","keys":["a","b","c","d","e","f","g"]}""", "keys must be a list of 1 to 6 key names")]
    [InlineData("""{"op":"type"}""", "text must be a string")]
    [InlineData("""{"op":"open","target":"  "}""", "target is empty")]
    [InlineData("""{"op":"el_press"}""", "n must be a number")]
    [InlineData("""{"op":"eval"}""", "unknown op eval")]
    [InlineData("""{"x":1}""", "op is required")]
    public void RefusesBadCommands(string json, string message)
    {
        var e = Assert.Throws<Command.DecodeError>(() => D(json));
        Assert.Equal(message, e.Message);
    }

    [Fact]
    public void TextAndTargetLimitsCountCharacters()
    {
        Assert.Throws<Command.DecodeError>(() => Command.Decode(new JsonObject { ["op"] = "type", ["text"] = new string('a', 2001) }));
        Command.Decode(new JsonObject { ["op"] = "type", ["text"] = string.Concat(Enumerable.Repeat("😀", 2000)) });
        var e = Assert.Throws<Command.DecodeError>(() => Command.Decode(new JsonObject { ["op"] = "open", ["target"] = new string('a', 201) }));
        Assert.Equal("target is longer than 200 characters", e.Message);
    }

    [Fact]
    public void PointsForTheSelfTargetCheck()
    {
        Assert.Single(new Command.Click(1, 2, MouseButton.Left, 1).Points);
        Assert.Equal(2, new Command.Drag(1, 2, 3, 4).Points.Count);
        Assert.Empty(new Command.Move(1, 2).Points);
    }
}

public class KeyTests
{
    [Fact]
    public void NamesAndAliases()
    {
        Assert.Equal("cmd", Keys.Normalize("Command"));
        Assert.Equal("alt", Keys.Normalize("⌥"));
        Assert.Equal("return", Keys.Normalize("Enter"));
        // Windows' names, as anton sends them on win32: delete and del are Delete, backspace is Backspace.
        Assert.Equal("backspace", Keys.Normalize("backspace"));
        Assert.Equal("delete", Keys.Normalize("del"));
        Assert.Equal("win", Keys.Normalize("Windows"));
        Assert.Equal("win", Keys.Normalize("super"));
        Assert.Equal("power", Keys.Normalize("power"));
        Assert.Null(Keys.Normalize("hyper"));
        Assert.Null(Keys.Normalize(" "));
    }

    [Fact]
    public void WindowsVirtualKeys()
    {
        Assert.Equal(0x41, Keys.Vk["a"]);
        Assert.Equal(0x30, Keys.Vk["0"]);
        Assert.Equal(0x0D, Keys.Vk["return"]);
        Assert.Equal(0x2E, Keys.Vk["delete"]);
        Assert.Equal(0x08, Keys.Vk["backspace"]);
        Assert.Equal(0x2E, Keys.Vk["forwarddelete"]);
        Assert.Equal(0x5B, Keys.Vk["win"]);
        Assert.True(Keys.IsModifier("win"));
        Assert.Equal(0x1B, Keys.Vk["escape"]);
        Assert.Equal(0x70, Keys.Vk["f1"]);
        Assert.Equal(0x7B, Keys.Vk["f12"]);
        Assert.Equal(Keys.Vk["ctrl"], Keys.Vk["cmd"]);
        Assert.True(Keys.IsExtended(Keys.Vk["left"]));
        Assert.False(Keys.IsExtended(Keys.Vk["a"]));
    }

    [Fact]
    public void CmdIsCtrlOnWindows()
    {
        Assert.Equal("ctrl", Keys.OnWindows("cmd"));
        Assert.Equal(["ctrl", "l"], Keys.OnWindows(["cmd", "l"]));
        Assert.Equal(["ctrl", "c"], Keys.OnWindows(["cmd", "ctrl", "c"]));
    }
}

public class ChordTests
{
    [Fact]
    public void RefusesSessionChordsInAnyOrderOrSpelling()
    {
        Assert.True(ChordRefusal.IsRefused(["cmd", "ctrl", "q"]));
        Assert.True(ChordRefusal.IsRefused(["Command", "Shift", "Q"]));
        Assert.True(ChordRefusal.IsRefused(["opt", "cmd", "esc"]));
        Assert.True(ChordRefusal.IsRefused(["cmd", "option", "shift", "escape"]));
        Assert.True(ChordRefusal.IsRefused(["ctrl", "cmd", "power"]));
        Assert.True(ChordRefusal.IsRefused(["ctrl", "alt", "cmd", "eject"]));
    }

    [Fact]
    public void AnExtraKeyOrFnDoesNotGetPast()
    {
        Assert.True(ChordRefusal.IsRefused(["cmd", "alt", "shift", "q", "a"]));
        Assert.True(ChordRefusal.IsRefused(["a", "cmd", "shift", "q"]));
        Assert.True(ChordRefusal.IsRefused(["fn", "ctrl", "cmd", "q"]));
        Assert.True(ChordRefusal.IsRefused(["fn", "cmd", "alt", "esc"]));
    }

    [Fact]
    public void RefusesWindowsSecurityAndTaskManagerChords()
    {
        Assert.True(ChordRefusal.IsRefused(["ctrl", "alt", "del"]));
        Assert.True(ChordRefusal.IsRefused(["ctrl", "alt", "delete"]));
        Assert.True(ChordRefusal.IsRefused(["win", "l"]));
        Assert.True(ChordRefusal.IsRefused(["windows", "shift", "l"]));
        Assert.True(ChordRefusal.IsRefused(["cmd", "alt", "forwarddelete"]));
        Assert.True(ChordRefusal.IsRefused(["ctrl", "shift", "escape"]));
        Assert.True(ChordRefusal.IsRefused(["cmd", "shift", "esc"]));
        Assert.True(ChordRefusal.IsRefused(["ctrl", "alt", "shift", "forwarddelete"]));
    }

    [Fact]
    public void AllowsOrdinaryShortcuts()
    {
        Assert.False(ChordRefusal.IsRefused(["cmd", "q"]));
        Assert.False(ChordRefusal.IsRefused(["cmd", "shift", "t"]));
        Assert.False(ChordRefusal.IsRefused(["cmd", "a"]));
        Assert.False(ChordRefusal.IsRefused(["alt", "shift", "q"]));
        Assert.False(ChordRefusal.IsRefused(["ctrl", "alt", "backspace"]));
        Assert.False(ChordRefusal.IsRefused(["win", "e"]));
        Assert.False(ChordRefusal.IsRefused(["shift", "escape"]));
        Assert.False(ChordRefusal.IsRefused(["alt", "f4"]));
    }

    [Fact]
    public void RefusesTypingWithCmdOrCtrlHeld()
    {
        Assert.True(ChordRefusal.TypingRefused(["cmd"]));
        Assert.True(ChordRefusal.TypingRefused(["win"]));
        Assert.True(ChordRefusal.TypingRefused(["control"]));
        Assert.False(ChordRefusal.TypingRefused(["shift"]));
    }
}

public class ShortcutTests
{
    [Fact]
    public void ParsesWindowsDefaultAndHotkeyBits()
    {
        Assert.Equal("ctrl+alt+space", Shortcut.Fallback);
        var s = Shortcut.Parse(Shortcut.Fallback)!;
        Assert.Equal((ushort)0x20, s.Vk);
        Assert.Equal(Shortcut.ModControl | Shortcut.ModAlt | Shortcut.ModNoRepeat, s.HotkeyModifiers);
        Assert.Equal([(ushort)0x20, (ushort)0x11, (ushort)0x12], s.HeldVks);
        Assert.Equal(Shortcut.ModControl | Shortcut.ModShift | Shortcut.ModNoRepeat, Shortcut.Parse("cmd+shift+space")!.HotkeyModifiers);
        Assert.Null(Shortcut.Parse("space"));
        Assert.Null(Shortcut.Parse("ctrl+shift"));
        Assert.Null(Shortcut.Parse("fn+space"));
        Assert.Null(Shortcut.Parse("ctrl+a+b"));
    }

    [Fact]
    public void TalkTrackerDownAndUp()
    {
        var t = new TalkTracker();
        Assert.Equal(TalkTracker.Edge.Down, t.HotkeyPressed());
        Assert.Null(t.HotkeyPressed());
        Assert.Null(t.Poll(true));
        Assert.Equal(TalkTracker.Edge.Up, t.Poll(false));
        Assert.Null(t.Poll(false));
    }
}

public class ElementTests
{
    static ElementEntry<int> Entry(string role, bool enabled = true, string? layer = null, int x = 0, int y = 0, bool actionable = true) =>
        new(new ElementItem(role, role, null, enabled, layer, null, x, y, 10, 10), actionable,
            new ElementSnapshot(role, role, [0, 0, 1, 1], enabled, 1), 0);

    [Fact]
    public void LayersFirstThenActionableThenReadingOrder()
    {
        var items = new[]
        {
            Entry("text", actionable: false), Entry("button", enabled: false), Entry("b2", x: 50, y: 100),
            Entry("b1", x: 10, y: 100), Entry("sheetButton", layer: "dialog", x: 500, y: 500),
        };
        var (output, cut) = ElementOrdering.Numbered(items, 150);
        Assert.Equal(["sheetButton", "b1", "b2", "button", "text"], output.Select(e => e.Item.Role));
        Assert.Equal([1, 2, 3, 4, 5], output.Select(e => e.Item.N));
        Assert.False(cut);
    }

    [Fact]
    public void CapsAt150()
    {
        var (output, cut) = ElementOrdering.Numbered(Enumerable.Range(0, 200).Select(i => Entry($"b{i}", x: i)).ToList());
        Assert.Equal(150, output.Count);
        Assert.True(cut);
    }

    [Fact]
    public void PathKeepsTheLastThreeContainersOutermostFirst()
    {
        Assert.Equal("", ElementNaming.Path([]));
        Assert.Equal("Sound", ElementNaming.Path(["Sound"]));
        Assert.Equal("Sound > Output > Devices", ElementNaming.Path(["Settings", "Sound", "Output", "Devices"]));
    }

    [Fact]
    public void NamingSkipsGeneratedIds()
    {
        Assert.Equal("", ElementNaming.Name("", "", "", "1001"));
        Assert.Equal("searchBox", ElementNaming.Name("", "", "", "searchBox"));
        Assert.Equal("Send", ElementNaming.Name("Send", "", "", "12"));
        Assert.Equal("Search", ElementNaming.Name("", "", "Search", "x"));
        Assert.Equal(60, ElementNaming.Capped(new string('a', 80)).Length);
        Assert.Equal("a b", ElementNaming.Capped("  a \n\t b "));
    }

    [Fact]
    public void StaleCheck()
    {
        var then = new ElementSnapshot("button", "Send", [10, 10, 60, 24], true, 5);
        Assert.Null(ElementCheck.Changed(then, then));
        Assert.Null(ElementCheck.Changed(then, then with { Frame = [10.9, 10, 60, 24] }));
        Assert.Equal("The element moved since the screenshot.", ElementCheck.Changed(then, then with { Frame = [11.4, 10, 60, 24] }));
        Assert.Equal("The element's label changed.", ElementCheck.Changed(then, then with { Name = "Delete" }));
        Assert.Equal("The element is in another app now.", ElementCheck.Changed(then, then with { Pid = 6 }));
        Assert.Equal("The element's role changed.", ElementCheck.Changed(then, then with { Role = "link" }));
        Assert.Equal("The element is gone.", ElementCheck.Changed(then, null));
        Assert.Equal((40.0, 22.0), then.Center);
    }

    [Fact]
    public void StoreKeepsTheLastEight()
    {
        var store = new ElementTableStore<int>(8);
        for (var i = 0; i < 10; i++) store.Add($"t{i}", 1, [Entry("b")]);
        Assert.False(store.Has("t1"));
        Assert.True(store.Has("t2"));
        Assert.Equal(1, store.PidOf("t9"));
        Assert.NotNull(store.Lookup("t9", 0));
        Assert.Null(store.Lookup("t9", 3));
    }
}

public class ArbiterTests
{
    static ObservedInput I(ObservedInput.InputKind k, double t, ushort? code = null, long data = 0, ulong? flags = null) => new(k, t, code, data, flags);
    const ObservedInput.InputKind KeyDown = ObservedInput.InputKind.KeyDown;

    [Fact]
    public void EscTwiceStopsALiveCallOrPendingWorkAndTheFirstEscNeverUsesThePairUp()
    {
        var a = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(KeyDown, 0, 0x1B), false, true));
        Assert.Equal(InputArbiter.Decision.Escape, a.Observe(I(KeyDown, 0.4, 0x1B), false, true));
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(KeyDown, 3, 0x1B), false, true));
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(KeyDown, 6, 0x1B), false, true));
        var idle = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.Ignore, idle.Observe(I(KeyDown, 0, 0x1B), false));
        Assert.Equal(InputArbiter.Decision.Ignore, idle.Observe(I(KeyDown, 0.3, 0x1B), false));
        var step = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.UserInput, step.Observe(I(KeyDown, 0, 0x1B), true));
        Assert.Equal(InputArbiter.Decision.Escape, step.Observe(I(KeyDown, 0.5, 0x1B), false));
        var latch = new StopLatch();
        Assert.True(latch.Set(StopState.UserInput));
        Assert.True(latch.Set(StopState.Escape));
        Assert.False(latch.Set(StopState.Escape));
    }

    [Fact]
    public void EscapeTwiceWithinASecondStops()
    {
        var a = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(KeyDown, 0, 0x1B), true));
        Assert.Equal(InputArbiter.Decision.Escape, a.Observe(I(KeyDown, 0.9, 0x1B), true));
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(KeyDown, 3, 0x1B), true));
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(KeyDown, 4.5, 0x1B), true));
    }

    [Fact]
    public void TakeoverOnlyWhileBusy()
    {
        var a = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(ObservedInput.InputKind.MouseDown, 0), false));
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(ObservedInput.InputKind.MouseDown, 0), true));
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(ObservedInput.InputKind.Scroll, 0), true));
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(ObservedInput.InputKind.KeyUp, 0), true));
    }

    [Fact]
    public void IgnoresOurOwnTaggedEvents()
    {
        Assert.Equal(InputArbiter.Decision.Ignore, new InputArbiter().Observe(I(ObservedInput.InputKind.MouseDown, 0, data: Tag.CoworkEventTag), true));
        Assert.Equal(0x434F574B, Tag.CoworkEventTag);
    }

    [Fact]
    public void ThreeMovesInAQuarterSecond()
    {
        var a = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(ObservedInput.InputKind.MouseMove, 0), true));
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(ObservedInput.InputKind.MouseMove, 0.1), true));
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(ObservedInput.InputKind.MouseMove, 0.2), true));
        var b = new InputArbiter();
        b.Observe(I(ObservedInput.InputKind.MouseMove, 0), true);
        b.Observe(I(ObservedInput.InputKind.MouseMove, 0.3), true);
        Assert.Equal(InputArbiter.Decision.Ignore, b.Observe(I(ObservedInput.InputKind.MouseMove, 0.6), true));
    }

    [Fact]
    public void UnchangedModifierStateIsIgnored()
    {
        var a = new InputArbiter();
        Assert.Equal(InputArbiter.Decision.Ignore, a.Observe(I(ObservedInput.InputKind.FlagsChanged, 0, flags: 0), true));
        Assert.Equal(InputArbiter.Decision.UserInput, a.Observe(I(ObservedInput.InputKind.FlagsChanged, 0, flags: 0x10_0000), true));
    }

    [Fact]
    public void EscTwiceWhileIdleLatchesNothing()
    {
        var a = new InputArbiter();
        var latch = new StopLatch();
        foreach (var t in new[] { 0.0, 0.5 })
            if (StopGate.Latch(a.Observe(I(KeyDown, t, 0x1B), false), false) is { } s) latch.Set(s);
        Assert.Null(latch.Pending);
    }
}

public class StopTests
{
    [Fact]
    public void EscapeTwiceIsReportedOnceByTheNextObserve()
    {
        var a = new InputArbiter();
        var latch = new StopLatch();
        foreach (var t in new[] { 0.0, 0.5 })
            if (a.Observe(new ObservedInput(ObservedInput.InputKind.KeyDown, t, 0x1B), true) == InputArbiter.Decision.Escape) latch.Set(StopState.Escape);
        Assert.Equal(StopState.Escape, latch.Pending);
        Assert.Equal(StopState.Escape, latch.Take());
        Assert.Null(latch.Take());
    }

    [Fact]
    public void EscapeWinsOverAnEarlierStop()
    {
        var latch = new StopLatch();
        Assert.True(latch.Set(StopState.UserInput));
        Assert.False(latch.Set(StopState.StopRequest));
        Assert.Equal(StopState.UserInput, latch.Pending);
        latch.Set(StopState.Escape);
        Assert.Equal(StopState.Escape, latch.Take());
        Assert.Equal("user_input", StopState.UserInput.Raw());
        Assert.Equal("stop_request", StopState.StopRequest.Raw());
        Assert.Equal("escape", StopState.Escape.Raw());
    }

    [Fact]
    public void ApprovingAConfirmIsNotATakeover()
    {
        var grace = new ConfirmGrace();
        grace.Set(true, 10);
        Assert.Null(StopGate.Latch(InputArbiter.Decision.UserInput, grace.Suspended(10.2)));
        Assert.Equal(StopState.Escape, StopGate.Latch(InputArbiter.Decision.Escape, grace.Suspended(10.2)));
        grace.Set(false, 10);
        Assert.True(grace.Suspended(11.4));
        Assert.False(grace.Suspended(11.5));
        grace.Set(true, 20);
        grace.Set(false, 20);
        grace.ActStarted();
        Assert.False(grace.Suspended(20.1));
    }

    [Fact]
    public void AnIncompleteOrFailedScanHoldsTheFrame()
    {
        var mask = Assert.IsType<MaskDecision.Mask>(MaskDecision.Combine([new MaskScan.Complete([[1, 2, 3, 4]]), new MaskScan.Complete([])]));
        Assert.Single(mask.Rects);
        Assert.Equal("mask_scan_incomplete", Assert.IsType<MaskDecision.Hold>(MaskDecision.Combine([new MaskScan.Complete([]), new MaskScan.Incomplete()])).Reason);
        Assert.Equal("ax_read_failed", Assert.IsType<MaskDecision.Hold>(MaskDecision.Combine([new MaskScan.Failed(), new MaskScan.Complete([])])).Reason);
        Assert.IsType<MaskDecision.Mask>(MaskDecision.Combine([]));
    }

    [Fact]
    public void OnlyTheFrontmostHoldsOnAnUnfinishedScan()
    {
        Assert.IsType<MaskScan.Complete>(ScanCache.Settle(new MaskScan.Incomplete(), false, false));
        Assert.IsType<MaskScan.Complete>(ScanCache.Settle(new MaskScan.Failed(), false, false));
        Assert.IsType<MaskScan.Incomplete>(ScanCache.Settle(new MaskScan.Incomplete(), true, false));
        Assert.IsType<MaskScan.Failed>(ScanCache.Settle(new MaskScan.Failed(), false, true));
    }
}

public class InputPollTests
{
    static InputPoll.Sample S(double t, uint tick, int x = 0, int y = 0, bool left = false, bool esc = false, ulong mods = 0, double injected = -10, bool talk = false) =>
        new(t, tick, x, y, left, false, false, esc, mods, injected, talk);

    [Fact]
    public void FirstPollOnlySetsTheBaseline() => Assert.Empty(new InputPoll().Feed(S(0, 1, esc: true)));

    [Fact]
    public void EscEdgesAreKeyDowns()
    {
        var p = new InputPoll();
        p.Feed(S(0, 1));
        var e = Assert.Single(p.Feed(S(0.02, 2, esc: true)));
        Assert.Equal(Keys.EscapeVk, e.KeyCode);
        Assert.Empty(p.Feed(S(0.04, 2, esc: true)));
    }

    [Fact]
    public void MovesClicksKeysAndModifiers()
    {
        var p = new InputPoll();
        p.Feed(S(0, 1));
        Assert.Equal(ObservedInput.InputKind.MouseMove, Assert.Single(p.Feed(S(0.02, 2, x: 5))).Kind);
        Assert.Contains(p.Feed(S(0.04, 3, x: 5, left: true)), e => e.Kind == ObservedInput.InputKind.MouseDown);
        Assert.Equal(ObservedInput.InputKind.MouseDrag, Assert.Single(p.Feed(S(0.06, 4, x: 9, left: true))).Kind);
        Assert.Equal(ObservedInput.InputKind.KeyDown, Assert.Single(p.Feed(S(0.08, 5, x: 9))).Kind);
        Assert.Equal(ObservedInput.InputKind.FlagsChanged, p.Feed(S(0.10, 6, x: 9, mods: 0x40000))[0].Kind);
    }

    [Fact]
    public void OurOwnInputAndTheTalkKeyAreNotATakeover()
    {
        var p = new InputPoll();
        p.Feed(S(0, 1));
        Assert.Empty(p.Feed(S(0.02, 2, x: 30, left: true, injected: 0.01)));
        Assert.Empty(p.Feed(S(0.30, 3, x: 30, mods: 0x40000, talk: true)));
        Assert.Empty(p.Feed(S(0.32, 4, x: 30, mods: 0x40000, talk: true)));
    }

    [Fact]
    public void ContinuousMovementAddsUpToATakeover()
    {
        var p = new InputPoll();
        var a = new InputArbiter();
        p.Feed(S(0, 1));
        var decisions = new List<InputArbiter.Decision>();
        for (var i = 1; i <= 4; i++)
            foreach (var e in p.Feed(S(i * 0.05, (uint)(1 + i), x: i * 3))) decisions.Add(a.Observe(e, true));
        Assert.Contains(InputArbiter.Decision.UserInput, decisions);
    }
}

public class ReadTextTests
{
    [Fact]
    public void CollapsesSkipsRepeatsAndKeepsPaths()
    {
        var t = new ReadText();
        t.Add("  Sam   Rivera ", "Messages");
        t.Add("Sam Rivera", "Messages");
        t.Add("   ", "Messages");
        t.Add("Lunch at noon?", "Messages > Thread");
        Assert.Equal([new ReadText.Line("Sam Rivera", "Messages"), new ReadText.Line("Lunch at noon?", "Messages > Thread")], t.Lines);
        Assert.False(t.Cut);
    }

    [Fact]
    public void CapsLinesAndTotal()
    {
        var t = new ReadText();
        t.Add(new string('a', 1000), "");
        Assert.Equal(ReadText.MaxLineChars, t.Lines[0].Text.Length);
        Assert.EndsWith("…", t.Lines[0].Text);
        var i = 0;
        while (t.Add($"line {i} " + new string('b', 200), "")) i++;
        Assert.True(t.Cut);
        Assert.True(t.Chars <= ReadText.MaxChars);
        Assert.False(t.Add("more", ""));
    }

    [Fact]
    public void CapsLineCount()
    {
        var t = new ReadText();
        for (var i = 0; i < ReadText.MaxLines + 10; i++) t.Add($"{i}", "");
        Assert.Equal(ReadText.MaxLines, t.Lines.Count);
        Assert.True(t.Cut);
        Assert.Equal(true, t.Json()["cut"]);
    }

    // ENG-5836, the owner's 17:56 call: Slack's sidebar came first and the newest message (a stats table) was cut.
    [Fact]
    public void AWindowsTextKeepsItsEnd()
    {
        var t = new ReadText(ReadText.Keep.End);
        for (var i = 0; i < ReadText.MaxLines + 40; i++) t.Add($"sidebar or message {i}", "");
        t.Add("Week Prior Change", "Messages");
        Assert.True(t.Cut);
        Assert.True(t.Lines.Count <= ReadText.MaxLines);
        Assert.True(t.Chars <= ReadText.MaxChars);
        Assert.Equal("Week Prior Change", t.Lines[^1].Text);
        Assert.NotEqual("sidebar or message 0", t.Lines[0].Text);
        var small = new ReadText(ReadText.Keep.End);
        small.Add("one", "");
        small.Add("two", "");
        Assert.False(small.Cut);
        Assert.Equal(new[] { "one", "two" }, small.Lines.Select(l => l.Text));
    }

    [Fact]
    public void TabStripKeepsTheSelectedAndItsNeighbours()
    {
        Assert.Equal((0, 5), TabStrip.Kept(5, 3));
        Assert.Equal((145, 155), TabStrip.Kept(300, 150));
        Assert.Equal((0, 10), TabStrip.Kept(300, 2));
        Assert.Equal((290, 300), TabStrip.Kept(300, 299));
        Assert.Equal((0, 10), TabStrip.Kept(300, null));
        Assert.Equal((0, 0), TabStrip.Kept(0, null));
    }
}

public class FrameGateTests
{
    [Fact]
    public void ReportsTheChangedRect()
    {
        var gate = new FrameGate();
        var blank = new byte[FrameGate.Cols * FrameGate.Rows];
        Assert.Equal([0, 0, 1280, 800], gate.Feed(blank, 1280, 800)!);
        Assert.Null(gate.Feed(blank, 1280, 800));
        var next = (byte[])blank.Clone();
        next[10 * FrameGate.Cols + 20] = 200;
        Assert.Equal([100, 50, 5, 5], gate.Feed(next, 1280, 800)!);
    }

    [Fact]
    public void SamplesLumaFromBgra()
    {
        var px = new byte[4 * 4 * 4];
        for (var i = 0; i < px.Length; i += 4) { px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; px[i + 3] = 255; }
        var grid = FrameGate.Grid(px, 4, 4, 16);
        Assert.All(grid, b => Assert.Equal(255, b));
    }
}

public class WindowStackTests
{
    static ListedWindow W(int pid, string app, double x, double y, double w, double h, bool visible = true, bool cloaked = false,
        bool min = false, bool tool = false, bool appWin = false, bool owned = false, bool transparent = false, string title = "") =>
        new(pid, app, title, x, y, w, h, visible, cloaked, min, tool, appWin, owned, transparent);

    [Fact]
    public void KeepsNormalVisibleWindowsInOrder()
    {
        var list = WindowStack.AppWindows([
            W(1, "Widget", 0, 0, 3000, 2000, tool: true),
            W(2, "Slack", 0, 0, 800, 600, title: "general"),
            W(3, "Tiny", 0, 0, 40, 40),
            W(4, "Hidden", 0, 0, 800, 600, cloaked: true),
            W(5, "Min", 0, 0, 800, 600, min: true),
            W(6, "Dialog", 0, 0, 300, 200, owned: true),
            W(7, "Edge", 100, 100, 1200, 800, title: new string('t', 300)),
            W(8, "Tool with taskbar", 0, 0, 300, 300, tool: true, appWin: true),
        ]);
        Assert.Equal(["Slack", "Edge", "Tool with taskbar"], list.Select(w => w.App));
        Assert.Equal(new VisibleWindow(2, "Slack", "general", 0, 0, 800, 600), list[0]);
        Assert.Equal(200, list[1].Title.Length);
    }

    [Fact]
    public void ClickThroughWindowsAreLookedThrough()
    {
        var windows = new[] { W(10, "Cowork", 0, 0, 3000, 2000, transparent: true, tool: true), W(20, "Notepad", 100, 100, 500, 500), W(10, "Cowork", 0, 0, 2000, 2000) };
        Assert.Equal(20, WindowStack.OwnerAt(150, 150, windows));
        Assert.Equal(10, WindowStack.OwnerAt(50, 50, windows));
        Assert.Null(WindowStack.OwnerAt(5000, 10, windows));
    }

    [Fact]
    public void FrontmostOtherSkipsOurOwn()
    {
        var windows = new[] { W(10, "Cowork", 0, 0, 800, 600), W(20, "Notepad", 0, 0, 800, 600) };
        Assert.Equal(20, WindowStack.FrontmostOther(windows, new HashSet<int> { 10 }));
        Assert.Null(WindowStack.FrontmostOther(windows, new HashSet<int> { 10, 20 }));
    }

    [Fact]
    public void RunningAppsOnOtherDesktopsComeAfterTheOnesShown()
    {
        static ListedWindow W(int pid, bool cloaked = false, bool minimized = false, bool tool = false) =>
            new(pid, "", "", 0, 0, minimized ? 0 : 800, minimized ? 0 : 600, true, cloaked, minimized, tool, false, false);
        var windows = new[] { W(20), W(40), W(50, cloaked: true), W(60, minimized: true), W(70, tool: true), W(7) };
        Assert.Equal([30, 20, 40, 50, 60], WindowStack.RunningPids(30, windows, new HashSet<int> { 7 }));
        Assert.Equal([20, 40, 50, 60], WindowStack.RunningPids(7, windows, new HashSet<int> { 7 }));
    }
}

public class WindowScopeTests
{
    [Fact]
    public void WalksTheWindowInFrontAndWhatFloatsOnItOnlyNamingTheOthers()
    {
        // Two Chrome windows and a dialog: the front one and the dialog are read, the other is named.
        var (walked, named) = WindowScope.Split(3, new HashSet<int> { 2 });
        Assert.Equal([0, 2], walked);
        Assert.Equal([1], named);
        // A dialog window in front: it and the window it belongs to are read.
        (walked, named) = WindowScope.Split(3, new HashSet<int> { 0 });
        Assert.Equal([0, 1], walked);
        Assert.Equal([2], named);
        Assert.Empty(WindowScope.Split(0, new HashSet<int>()).Walked);
    }

    [Fact]
    public void NamesAtMostTenOtherWindowsByTitle()
    {
        Assert.Equal(WindowScope.MaxNamed, WindowScope.Split(15, new HashSet<int>()).Named.Count);
        Assert.Equal(["Signup form - Google Chrome", "Docs"], WindowScope.Titles(["Signup form - Google Chrome", "", "  Docs  "]));
    }
}
