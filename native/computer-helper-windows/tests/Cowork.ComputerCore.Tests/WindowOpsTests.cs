using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

public class WindowOpsTests
{
    static readonly Box Work = new(0, 0, 1920, 1040);
    static readonly Box Now = new(100, 100, 800, 600);

    [Fact]
    public void GeometryStepsLandInsideTheWorkArea()
    {
        Assert.Equal(new Box(0, 0, 960, 1040), WindowOps.Frame("tile", Now, Work, null, null, null, null, "left"));
        Assert.Equal(new Box(960, 520, 960, 520), WindowOps.Frame("tile", Now, Work, null, null, null, null, "bottom_right"));
        Assert.Equal(Work, WindowOps.Frame("maximize", Now, Work, null, null, null, null, null));
        Assert.Equal(new Box(10, 20, 800, 600), WindowOps.Frame("move", Now, Work, 10, 20, null, null, null));
        Assert.Equal(new Box(100, 100, 120, 1040), WindowOps.Frame("resize", Now, Work, null, null, 5, 5000, null));
    }

    [Fact]
    public void AWindowIsCentredOrSizedAboutItsCentreAndStaysOnItsMonitor()
    {
        Assert.Equal(new Box(560, 220, 800, 600), WindowOps.Frame("tile", Now, Work, null, null, null, null, "center"));
        Assert.Equal(new Box(0, 25, 1000, 750), WindowOps.Frame("tile", Now, Work, null, null, null, null, "bigger"));
        Assert.Equal(new Box(180, 160, 640, 480), WindowOps.Frame("tile", Now, Work, null, null, null, null, "smaller"));
        Assert.Equal(Work, WindowOps.Frame("tile", new Box(0, 0, 1900, 1000), Work, null, null, null, null, "bigger"));
    }

    [Fact]
    public void ABadAskHasNoFrame()
    {
        Assert.Null(WindowOps.Frame("tile", Now, Work, null, null, null, null, "middle"));
        Assert.Null(WindowOps.Frame("move", Now, Work, 1, null, null, null, null));
        Assert.Null(WindowOps.Frame("close", Now, Work, null, null, null, null, null));
        Assert.Null(WindowOps.Frame("frame", Now, Work, double.NaN, 0, 10, 10, null));
        Assert.Contains("raise", WindowOps.Ops);
    }

    [Fact]
    public void AMenuPathMatchesEachLevelLoosely()
    {
        string[][] levels = [["&File", "F&ormat", "View"], ["&Word Wrap", "&Font...\tCtrl+F"]];
        Assert.Equal([1, 1], WindowOps.MenuPathIndexes(["format", "Font…"], (l, _) => levels[l]));
        Assert.Null(WindowOps.MenuPathIndexes(["Format", "Bold"], (l, _) => levels[l]));
        Assert.Null(WindowOps.MenuPathIndexes([], (l, _) => levels[l]));
    }
}
