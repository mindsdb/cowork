using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

public class RunningAppMatchTests
{
    // Front to back: Word in front of Notepad, then WordPad.
    static readonly RunningApp[] Apps =
    [
        new("Microsoft Word", "winword.exe", @"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE"),
        new("Notepad", "notepad.exe", @"C:\Windows\System32\notepad.exe"),
        new("WordPad", "wordpad.exe", @"C:\Program Files\Windows NT\Accessories\wordpad.exe"),
    ];

    static IEnumerable<string> Ids(int i) => i == 1 ? ["Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"] : [];

    [Theory]
    [InlineData("Microsoft Word", 0)]
    [InlineData("notepad", 1)]
    [InlineData("WINWORD.EXE", 0)]
    [InlineData("winword", 0)]
    [InlineData("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", 1)]
    [InlineData(@"c:\windows\system32\notepad.exe", 1)]
    // Main sends the Start menu's name: "Word" is a whole word of the running "Microsoft Word".
    [InlineData("Word", 0)]
    [InlineData("wordpad", 2)]
    public void FindsTheRunningApp(string query, int expected) => Assert.Equal(expected, RunningAppMatch.Pick(query, Apps, Ids));

    [Fact]
    public void NeverAPrefixOrASlip()
    {
        RunningApp[] onlyWordPad = [Apps[2]];
        Assert.Null(RunningAppMatch.Pick("Word", onlyWordPad, _ => []));
        Assert.Null(RunningAppMatch.Pick("Notpad", [Apps[1]], _ => []));
        Assert.Null(RunningAppMatch.Pick("  ", Apps, Ids));
    }

    [Fact]
    public void TheFrontmostOfATie()
    {
        RunningApp[] two = [new("Visual Studio Code", "code.exe", null), new("Visual Studio 2022", "devenv.exe", null)];
        Assert.Equal(0, RunningAppMatch.Pick("Visual Studio", two, _ => []));
    }

    [Fact]
    public void ReadsAppIdsOnlyWhenTheCheapStepsMiss()
    {
        var asked = 0;
        Assert.Equal(1, RunningAppMatch.Pick("notepad.exe", Apps, i => { asked++; return Ids(i); }));
        Assert.Equal(0, asked);
    }
}

public class AppMatchRankCapTests
{
    [Fact]
    public void CapsTheRank()
    {
        string[] names = ["WordPad"];
        Assert.IsType<AppMatch.One>(AppMatch.Find("Word", names));
        Assert.IsType<AppMatch.None>(AppMatch.Find("Word", names, AppMatch.WholeWord));
    }

    [Fact]
    public void DropsAVendorWordOnlyWhenNothingMatches()
    {
        string[] names = ["Microsoft Word", "Word"];
        Assert.Equal(new AppMatch.One(0), AppMatch.Find("Microsoft Word", names));
        Assert.Equal(new AppMatch.One(0), AppMatch.Find("Adobe Acrobat", ["Acrobat"]));
        Assert.IsType<AppMatch.None>(AppMatch.Find("Microsoft", ["Word"]));
    }
}

public class FrameCheckTests
{
    static readonly double[] Field = [10, 10, 100, 20];

    [Fact]
    public void AFocusedPasswordFieldIsBlackedOutOrHoldsWithoutBounds()
    {
        var clean = new[] { new WindowScan(7, new MaskScan.Complete([]), true) };
        Assert.Equal(new MaskDecision.Hold("password_field_unbounded"), FrameCheck.Decide(new FocusRead.Secure(7, null), clean, false));
        var masked = Assert.IsType<MaskDecision.Mask>(FrameCheck.Decide(new FocusRead.Secure(7, Field), clean, false));
        Assert.Contains(Field, masked.Rects);
    }

    [Fact]
    public void TheSecureFocusAppsScanMustFinishEvenInTheBackground()
    {
        var background = new[] { new WindowScan(9, new MaskScan.Incomplete(), false) };
        Assert.IsType<MaskDecision.Mask>(FrameCheck.Decide(new FocusRead.Plain(), background, false));
        Assert.Equal(new MaskDecision.Hold("mask_scan_incomplete"), FrameCheck.Decide(new FocusRead.Secure(9, Field), background, false));
    }

    [Fact]
    public void AnElevatedWindowInFrontHoldsAsElevated()
    {
        Assert.Equal(new MaskDecision.Hold("elevated"), FrameCheck.Decide(new FocusRead.Plain(), [new WindowScan(4, new MaskScan.Elevated(), true)], false));
        Assert.IsType<MaskDecision.Mask>(FrameCheck.Decide(new FocusRead.Plain(), [new WindowScan(4, new MaskScan.Elevated(), false)], false));
    }

    [Fact]
    public void ASpentBudgetHoldsButOwnWindowsStillMask()
    {
        double[] own = [0, 0, 300, 200];
        var scans = new[] { new WindowScan(1, new MaskScan.Complete([own]), false) };
        Assert.Equal(new MaskDecision.Hold("mask_scan_incomplete"), FrameCheck.Decide(new FocusRead.Plain(), scans, true));
        Assert.Contains(own, Assert.IsType<MaskDecision.Mask>(FrameCheck.Decide(new FocusRead.Plain(), scans, false)).Rects);
    }
}

public class TabClickTests
{
    static readonly HashSet<int> Owners = [100];

    [Fact]
    public void ClicksOnlyTheBrowsersOwnWindowWithNoStopPending()
    {
        Assert.Null(TabClick.Refusal(false, 42, 42, Owners));
        Assert.Equal("stopped", TabClick.Refusal(true, 42, 42, Owners)?.Code);
        Assert.Equal("self_target", TabClick.Refusal(false, 100, 42, Owners)?.Code);
        Assert.Equal("element_missing", TabClick.Refusal(false, 7, 42, Owners)?.Code);
        Assert.Equal("element_missing", TabClick.Refusal(false, null, 42, Owners)?.Code);
    }
}

public class BoundedLinesTests
{
    [Fact]
    public void ReadsLinesAndSkipsOneOverTheCap()
    {
        var huge = "{\"id\":7,\"method\":\"act\",\"params\":{\"text\":\"" + new string('x', 5000) + "\"}}";
        var lines = new BoundedLines(new StringReader("{\"id\":1}\r\n" + huge + "\n\n{\"id\":2}"), maxChars: 1000);
        Assert.Equal(new BoundedLines.Whole("{\"id\":1}"), lines.Next());
        var tooLong = Assert.IsType<BoundedLines.TooLong>(lines.Next());
        Assert.Equal(7L, BoundedLines.IdIn(tooLong.Head));
        Assert.Equal(new BoundedLines.Whole(""), lines.Next());
        Assert.Equal(new BoundedLines.Whole("{\"id\":2}"), lines.Next());
        Assert.Null(lines.Next());
    }

    [Fact]
    public void ALineLongerThanTheReadBufferIsKeptWhole()
    {
        var line = new string('y', 20_000);
        var lines = new BoundedLines(new StringReader(line + "\n"));
        Assert.Equal(new BoundedLines.Whole(line), lines.Next());
        Assert.Null(lines.Next());
    }

    [Theory]
    [InlineData("{\"id\": \"a-1\", \"method\"", "a-1")]
    [InlineData("{\"method\":\"x\",\"id\":12", 12L)]
    public void FindsTheId(string head, object id) => Assert.Equal(id, BoundedLines.IdIn(head));

    [Fact]
    public void NoIdNoAnswer() => Assert.Null(BoundedLines.IdIn("{\"method\":\"act\",\"params\""));
}
