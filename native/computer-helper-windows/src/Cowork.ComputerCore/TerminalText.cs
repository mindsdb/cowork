namespace Cowork.ComputerCore;

/// <summary>
/// A terminal's output (contract v1.7; the Swift helper's TerminalText): a
/// terminal draws what it prints into one text control. Every other field's
/// value stays unread, but a terminal's is what "look at the terminal" is
/// about, so for a terminal app alone the read carries its last lines, as
/// `text` lines with the path "terminal", and the table lists it as one
/// read-only element with the role "terminal". The desktop masks secrets in it.
/// </summary>
public static class TerminalText
{
    public const string Role = "terminal";
    public const string Path = "terminal";
    public const string Name = "Terminal output";
    public const string ReadOnly = "The terminal's output can only be read.";
    public const int MaxLines = 80;
    public const int MaxChars = 4_000;
    /// <summary>How many lines back from the end a read asks the text control for.</summary>
    public const int ReadLines = 160;
    /// <summary>The most characters a read takes from it.</summary>
    public const int ReadChars = 24_000;

    /// <summary>The terminal apps, by their lowercased .exe name ("bundle").</summary>
    public static readonly IReadOnlySet<string> Exes = new HashSet<string>
    {
        "windowsterminal.exe", "conhost.exe", "openconsole.exe", "wezterm-gui.exe", "alacritty.exe",
    };

    public static bool IsTerminal(string bundle) => Exes.Contains(bundle.ToLowerInvariant());

    /// <summary>The last lines of `buffer` that fit: blank lines at its end dropped, each line's
    /// trailing spaces too, at most `maxLines` lines and `maxChars` characters. Cut when the
    /// buffer holds more before them; `bufferCut`: what was read is the end of a longer buffer.</summary>
    public static (List<string> Lines, bool Cut) Tail(string buffer, bool bufferCut = false, int maxLines = MaxLines, int maxChars = MaxChars)
    {
        var all = buffer.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n').Select(l => l.TrimEnd()).ToList();
        if (bufferCut && all.Count > 0) all.RemoveAt(0);
        while (all.Count > 0 && all[^1].Length == 0) all.RemoveAt(all.Count - 1);
        var kept = new List<string>();
        var chars = 0;
        var index = all.Count - 1;
        while (index >= 0 && kept.Count < maxLines)
        {
            var raw = all[index];
            var line = Json.Characters(raw) > ReadText.MaxLineChars ? Json.Prefix(raw, ReadText.MaxLineChars - 1) + "…" : raw;
            var count = Json.Characters(line);
            if (chars + count > maxChars) break;
            kept.Add(line);
            chars += count;
            index--;
        }
        kept.Reverse();
        return (kept, index >= 0 || bufferCut);
    }

    /// <summary>The table item's value: its last line that says something.</summary>
    public static string? LastLine(IReadOnlyList<string> lines) => lines.LastOrDefault(l => l.Trim().Length > 0);

    /// <summary>The read with a terminal's lines first, then the rest of the window's text as far as it fits.</summary>
    public static ReadText WithTerminal(IReadOnlyList<string> lines, bool cut, ReadText? other)
    {
        var read = new ReadText();
        foreach (var line in lines) read.Add(line, Path);
        foreach (var line in other?.Lines ?? []) read.Add(line.Text, line.Path);
        // Marked last: a cut read takes no more lines.
        if (cut || other?.Cut == true) read.MarkCut();
        return read;
    }

    /// <summary>
    /// Where a terminal's output area shows on the frame, and how much of it does: its
    /// visible part. Scrolled back, the control can reach far above the screen, so its
    /// corner is never on the frame; only what shows counts.
    /// </summary>
    public static ((int X, int Y, int W, int H) Rect, double Area)? Shown(double x, double y, double w, double h, Mapping mapping)
    {
        if (w <= 1 || h <= 1 || mapping.RectToShot(x, y, w, h) is not { } r) return null;
        return (r, (double)r.W * r.H);
    }
}
