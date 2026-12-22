using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

public class FrontRuleTests
{
    [Fact]
    public void WaitingAndOpeningDontNeedTheFront()
    {
        Assert.False(FrontRule.NeedsFront([new Command.Wait(100), new Command.Open("Notepad")]));
        Assert.False(FrontRule.NeedsFront([]));
        // v1.11: a background set never brings the app to the front.
        Assert.False(FrontRule.NeedsFront([new Command.ElSet(2, "x")]));
        Assert.True(FrontRule.NeedsFront([new Command.Wait(100), new Command.ElPress(3)]));
        Assert.True(FrontRule.NeedsFront([new Command.Press(["ctrl", "s"])]));
        Assert.True(FrontRule.NeedsFront([new Command.Type("hi")]));
        Assert.True(FrontRule.NeedsFront([new Command.Click(1, 2, MouseButton.Left, 1)]));
    }

    [Theory]
    [InlineData(true, true, false, FrontRule.Outcome.Stopped)]
    [InlineData(false, true, true, FrontRule.Outcome.Stopped)]
    [InlineData(true, false, false, FrontRule.Outcome.Front)]
    [InlineData(true, false, true, FrontRule.Outcome.Front)]
    [InlineData(false, false, true, FrontRule.Outcome.Failed)]
    public void EachPoll(bool front, bool stop, bool timedOut, FrontRule.Outcome expected) =>
        Assert.Equal(expected, FrontRule.Poll(front, stop, timedOut));

    [Fact]
    public void KeepsWaitingUntilOneOfThem() => Assert.Null(FrontRule.Poll(false, false, false));

    [Fact]
    public void RefusedBatches()
    {
        var notFront = FrontRule.Refused(FrontRule.Outcome.Failed, 3, "Notepad");
        Assert.Equal("not_front", notFront[0]["error"]);
        Assert.Equal("I couldn't bring Notepad to the front.", notFront[0]["message"]);
        Assert.All(notFront.Skip(1), r => Assert.Equal("skipped", r["error"]));
        Assert.Equal([0, 1, 2], notFront.Select(r => (int)r["i"]!));
        var stopped = FrontRule.Refused(FrontRule.Outcome.Stopped, 1, "Notepad");
        Assert.Equal("stopped", stopped.Single()["error"]);
        Assert.Equal("Stopped before this step.", stopped.Single()["message"]);
    }
}
