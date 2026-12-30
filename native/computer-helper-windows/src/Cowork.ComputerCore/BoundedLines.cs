using System.Text;
using System.Text.RegularExpressions;

namespace Cowork.ComputerCore;

/// <summary>
/// Newline-delimited requests read with a cap on each line, so one huge line
/// can't fill the helper's memory. A line past the cap is skipped to its end;
/// what comes back is its head, to find the request's id and answer it.
/// </summary>
public sealed class BoundedLines(TextReader reader, int maxChars = BoundedLines.DefaultMax)
{
    /// <summary>1 MiB of characters: far more than any request main sends (a typed text is at most 2000).</summary>
    public const int DefaultMax = 1 << 20;

    public abstract record Line;
    public sealed record Whole(string Text) : Line;
    public sealed record TooLong(string Head) : Line;

    readonly char[] buffer = new char[8192];
    int at, filled;

    /// <summary>The next line, or null at the end of the input.</summary>
    public Line? Next()
    {
        var sb = new StringBuilder();
        var over = false;
        while (true)
        {
            if (at == filled)
            {
                filled = reader.Read(buffer, 0, buffer.Length);
                at = 0;
                if (filled <= 0)
                {
                    filled = 0;
                    if (sb.Length == 0 && !over) return null;
                    return over ? new TooLong(sb.ToString()) : new Whole(sb.ToString().TrimEnd('\r'));
                }
            }
            var nl = Array.IndexOf(buffer, '\n', at, filled - at);
            var end = nl < 0 ? filled : nl;
            if (!over)
            {
                var take = Math.Min(end - at, maxChars - sb.Length);
                sb.Append(buffer, at, take);
                if (take < end - at) over = true;
            }
            at = nl < 0 ? filled : nl + 1;
            if (nl >= 0) return over ? new TooLong(sb.ToString(0, Math.Min(sb.Length, 200))) : new Whole(sb.ToString().TrimEnd('\r'));
        }
    }

    static readonly Regex IdField = new("\"id\"\\s*:\\s*(-?\\d+(?:\\.\\d+)?|\"(?:[^\"\\\\]|\\\\.){0,100}\")", RegexOptions.CultureInvariant);

    /// <summary>The request id in a line's head (a number or a string), or null.</summary>
    public static object? IdIn(string head)
    {
        var m = IdField.Match(head);
        if (!m.Success) return null;
        var v = m.Groups[1].Value;
        if (v.StartsWith('"')) return Regex.Unescape(v[1..^1]);
        return long.TryParse(v, out var n) ? (object)n : double.Parse(v, System.Globalization.CultureInfo.InvariantCulture);
    }
}
