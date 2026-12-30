using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

public class HarnessGuardTests
{
    [Fact]
    public void OffUnlessTheEnvironmentSetsIt()
    {
        var off = HarnessGuard.From(null);
        Assert.False(off.IsOn);
        Assert.True(off.Allows(42));
        Assert.True(off.Allows(null));
        Assert.False(HarnessGuard.From("  ").IsOn);
    }

    [Fact]
    public void LetsInputOutOnlyWithAnAllowedAppInFront()
    {
        var g = HarnessGuard.From("101, 202,303");
        Assert.True(g.IsOn);
        Assert.True(g.Allows(202));
        Assert.False(g.Allows(999));
        Assert.False(g.Allows(null));
    }

    [Fact]
    public void SetWithNoPidAllowsNothing()
    {
        var g = HarnessGuard.From("abc,-4,0");
        Assert.True(g.IsOn);
        Assert.False(g.Allows(1));
    }
}
