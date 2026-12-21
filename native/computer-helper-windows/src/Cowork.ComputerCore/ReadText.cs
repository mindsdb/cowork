namespace Cowork.ComputerCore;

/// <summary>
/// What a read task reads (contract v1.5, observe `text: true`): the static
/// text of the app's windows in reading order, each line with the named
/// containers above it. Never a field's value. Capped so a long page stays one request.
/// </summary>
public sealed class ReadText
{
    public const int MaxLines = 250;
    public const int MaxChars = 6_000;
    public const int MaxLineChars = 300;

    public sealed record Line(string Text, string Path);

    readonly List<Line> lines = [];
    public IReadOnlyList<Line> Lines => lines;
    public int Chars { get; private set; }
    public bool Cut { get; private set; }

    /// <summary>Adds one piece of text: whitespace collapsed, empty or a repeat of the line before
    /// skipped, at most MaxLineChars. False once full.</summary>
    public bool Add(string raw, string path)
    {
        if (Cut) return false;
        var text = string.Join(' ', raw.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (text.Length == 0 || (lines.Count > 0 && lines[^1].Text == text)) return true;
        var count = Cowork.ComputerCore.Json.Characters(text);
        var line = count > MaxLineChars ? Cowork.ComputerCore.Json.Prefix(text, MaxLineChars - 1) + "…" : text;
        var lineCount = Cowork.ComputerCore.Json.Characters(line);
        if (lines.Count >= MaxLines || Chars + lineCount > MaxChars)
        {
            Cut = true;
            return false;
        }
        lines.Add(new Line(line, path));
        Chars += lineCount;
        return true;
    }

    /// <summary>More was there than this read keeps.</summary>
    public void MarkCut() => Cut = true;

    public Dictionary<string, object?> Json() => new()
    {
        ["lines"] = lines.Select(l => new Dictionary<string, object?> { ["text"] = l.Text, ["path"] = l.Path }).ToList(),
        ["cut"] = Cut,
    };
}

/// <summary>A browser's tab strip in the element table: the selected tab and the ones nearest it.</summary>
public static class TabStrip
{
    public const int MaxTabs = 10;

    /// <summary>Which of a strip's `count` tabs to keep: [start, end).</summary>
    public static (int Start, int End) Kept(int count, int? selected, int most = MaxTabs)
    {
        if (count <= most) return (0, Math.Max(0, count));
        var centre = selected is { } s ? Math.Min(Math.Max(0, s), count - 1) : 0;
        var start = Math.Min(Math.Max(0, centre - most / 2), count - most);
        return (start, start + most);
    }
}
