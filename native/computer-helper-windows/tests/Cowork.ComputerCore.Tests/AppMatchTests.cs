using System.Text.Json.Nodes;
using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

/// <summary>The Start menu fixture main's tests read too (src/main/__fixtures__/start-menu-apps.json), so both pick alike.</summary>
public class AppMatchTests
{
    static JsonObject Fixture()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "src", "main", "__fixtures__", "start-menu-apps.json");
            if (File.Exists(candidate)) return JsonNode.Parse(File.ReadAllText(candidate))!.AsObject();
            dir = dir.Parent;
        }
        throw new FileNotFoundException("start-menu-apps.json");
    }

    public static IEnumerable<object[]> Cases() =>
        Fixture()["cases"]!.AsArray().Select(c => new object[] { c!["asked"]!.GetValue<string>() });

    [Theory]
    [MemberData(nameof(Cases))]
    public void PicksAsMainDoes(string asked)
    {
        var fixture = Fixture();
        var names = fixture["apps"]!.AsArray().Select(a => a!["Name"]!.GetValue<string>()).ToList();
        var c = fixture["cases"]!.AsArray().First(x => x!["asked"]!.GetValue<string>() == asked)!;
        var result = AppMatch.Find(asked, names);
        if (c["app"] is { } app)
            Assert.Equal(app.GetValue<string>(), Assert.IsType<AppMatch.One>(result) is var one ? names[one.Index] : null);
        else if (c["ambiguous"] is { } ambiguous)
            Assert.Equal(
                ambiguous.AsArray().Select(x => x!.GetValue<string>()).OrderBy(x => x),
                Assert.IsType<AppMatch.Ambiguous>(result).Indexes.Select(i => names[i]).OrderBy(x => x));
        else
            Assert.IsType<AppMatch.None>(result);
    }

    [Fact]
    public void PrefersAnAppOverItsUninstaller()
    {
        string[] names = ["Uninstall Zoom", "Zoom"];
        Assert.Equal(new AppMatch.One(1), AppMatch.Find("zoom", names));
        Assert.Equal(new AppMatch.One(0), AppMatch.Find("Uninstall Zoom", names));
        Assert.IsType<AppMatch.None>(AppMatch.Find("  ", names));
    }

    [Fact]
    public void NamesTheCandidates()
    {
        Assert.Equal("More than one app matches Git: Git GUI, Git Bash. Ask the person which one.", AppMatch.AmbiguousMessage("Git", ["Git GUI", "Git Bash"]));
    }
}
