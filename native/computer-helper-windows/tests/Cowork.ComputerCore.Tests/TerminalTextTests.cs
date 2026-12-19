// The Swift helper's TerminalTextTests, for the Windows terminals.
using Cowork.ComputerCore;
using Xunit;

namespace Cowork.ComputerCore.Tests;

public class TerminalTextTests
{
    [Fact]
    public void KnowsTheTerminalApps()
    {
        foreach (var exe in new[] { "windowsterminal.exe", "conhost.exe", "OpenConsole.exe" }) Assert.True(TerminalText.IsTerminal(exe));
        Assert.False(TerminalText.IsTerminal("chrome.exe"));
        Assert.False(TerminalText.IsTerminal("code.exe"));
    }

    [Fact]
    public void KeepsTheLastLinesWithoutTrailingBlanks()
    {
        var (lines, cut) = TerminalText.Tail("PS C:\\> type card.txt\r\nname: Ada Lovelace   \r\nemail: ada@example.com\r\ncompany: Acme\r\nPS C:\\> \r\n\r\n\r\n");
        Assert.Equal(["PS C:\\> type card.txt", "name: Ada Lovelace", "email: ada@example.com", "company: Acme", "PS C:\\>"], lines);
        Assert.False(cut);
        Assert.Equal("PS C:\\>", TerminalText.LastLine(lines));
    }

    [Fact]
    public void KeepsAtMostTheLastEightyLinesAndSaysItCut()
    {
        var (lines, cut) = TerminalText.Tail(string.Join("\n", Enumerable.Range(1, 200).Select(i => $"line {i}")));
        Assert.Equal(TerminalText.MaxLines, lines.Count);
        Assert.Equal("line 121", lines[0]);
        Assert.Equal("line 200", lines[^1]);
        Assert.True(cut);
    }

    [Fact]
    public void KeepsTheNewestWhenTheCharactersRunOut()
    {
        var longLine = new string('x', 250);
        var (lines, cut) = TerminalText.Tail(string.Join("\n", Enumerable.Range(1, 40).Select(i => $"{i} {longLine}")));
        Assert.StartsWith("40 ", lines[^1]);
        Assert.True(lines.Sum(l => l.Length) <= TerminalText.MaxChars);
        Assert.True(cut);
    }

    [Fact]
    public void DropsAPartialFirstLineOfABufferEnd()
    {
        var (lines, cut) = TerminalText.Tail("ail: ada@example.com\ncompany: Acme", bufferCut: true);
        Assert.Equal(["company: Acme"], lines);
        Assert.True(cut);
    }

    [Fact]
    public void TheReadPutsTheTerminalFirst()
    {
        var other = new ReadText();
        other.Add("Windows PowerShell", "");
        var read = TerminalText.WithTerminal(["name: Ada Lovelace", "company: Acme"], true, other);
        Assert.Equal(["terminal", "terminal", ""], read.Lines.Select(l => l.Path));
        Assert.True(read.Cut);
        Assert.False(TerminalText.WithTerminal([], false, null).Cut);
    }
}
