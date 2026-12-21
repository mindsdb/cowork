using System.Text.RegularExpressions;

namespace Cowork.ComputerCore;

/// <summary>
/// Which Start menu app a spoken name means, for `open`. The same ranking as
/// main's matchApp (src/main/computer-actions.ts) with Windows' options
/// (WINDOWS_APP_MATCH): exact, then ignoring spaces, then the first words,
/// then a whole word ("Edge" for "Microsoft Edge"), then a prefix, then a
/// slip in hearing. An uninstaller, help or docs entry ranks below every app
/// unless it is what was asked for. Of names that tie, the one spelled as
/// asked wins, then the shortest when it starts each of the others; any other
/// tie is ambiguous and its candidates go back so the person can be asked.
/// A name that matches nothing is tried once more without a leading vendor
/// word (Microsoft, Google, Adobe, Apple): "Microsoft Word" finds "Word".
/// src/main/__fixtures__/start-menu-apps.json holds the cases both pass.
/// </summary>
public static class AppMatch
{
    public abstract record Result;
    public sealed record One(int Index) : Result;
    public sealed record Ambiguous(IReadOnlyList<int> Indexes) : Result;
    public sealed record None : Result;

    static readonly Regex NotAnApp = new(@"\b(?:uninstall|help|documentation|docs|readme|manuals?|release notes)\b", RegexOptions.CultureInvariant);
    const int BelowEveryApp = 100;

    /// <summary>Lowercase words: ".app" off, a leading "the"/"my" and a trailing "app" off, anything not a letter or digit a space.</summary>
    public static string Normalize(string name)
    {
        var s = (name ?? "").ToLowerInvariant().Trim();
        s = Regex.Replace(s, @"\.app$", "");
        s = Regex.Replace(s, @"^(?:the|my)\s+", "");
        s = Regex.Replace(s, @"\s+app$", "");
        s = Regex.Replace(s, @"[^\p{L}\p{N}]+", " ");
        return s.Trim();
    }

    static int EditDistance(string a, string b)
    {
        var row = Enumerable.Range(0, b.Length + 1).ToArray();
        for (var i = 1; i <= a.Length; i++)
        {
            var prev = row[0];
            row[0] = i;
            for (var j = 1; j <= b.Length; j++)
            {
                var kept = row[j];
                row[j] = Math.Min(Math.Min(row[j] + 1, row[j - 1] + 1), prev + (a[i - 1] == b[j - 1] ? 0 : 1));
                prev = kept;
            }
        }
        return row[b.Length];
    }

    /// <summary>How well an app's (normalized) name answers what was asked: lower is closer, null is no match.</summary>
    public static int? Rank(string asked, string app)
    {
        if (app == asked) return 0;
        static string Squash(string s) => s.Replace(" ", "");
        if (Squash(app) == Squash(asked)) return 1;
        if (app.StartsWith(asked + " ", StringComparison.Ordinal)) return 2;
        if (app.Split(' ').Contains(asked) || app.EndsWith(" " + asked, StringComparison.Ordinal) || app.Contains(" " + asked + " ", StringComparison.Ordinal)) return 3;
        if (asked.Length >= 4 && app.StartsWith(asked, StringComparison.Ordinal)) return 4;
        var allowed = asked.Length >= 8 ? 2 : asked.Length >= 4 ? 1 : 0;
        if (allowed > 0 && EditDistance(Squash(asked), Squash(app)) <= allowed) return 5;
        return null;
    }

    /// <summary>Vendor words a person may put before an app's name ("Microsoft Word" for "Word").</summary>
    static readonly string[] Vendors = ["microsoft", "google", "adobe", "apple"];

    /// <summary>The app `asked` names; when nothing matches, tried once more without a leading vendor word.</summary>
    /// <summary>The closest rank that is still a whole-word match ("Edge" in "Microsoft Edge"): no prefix, no slip.</summary>
    public const int WholeWord = 3;

    /// <summary>The app `asked` names (ranks up to `maxRank`); when nothing matches, tried once more without a leading vendor word.</summary>
    public static Result Find(string asked, IReadOnlyList<string> names, int maxRank = int.MaxValue)
    {
        var first = FindOnce(asked, names, maxRank);
        if (first is not None) return first;
        var wanted = Normalize(asked);
        var vendor = Vendors.FirstOrDefault(v => wanted.StartsWith(v + " ", StringComparison.Ordinal));
        return vendor is null ? first : FindOnce(wanted[(vendor.Length + 1)..], names, maxRank);
    }

    static Result FindOnce(string asked, IReadOnlyList<string> names, int maxRank)
    {
        var wanted = Normalize(asked);
        if (wanted.Length == 0) return new None();
        var askedForDocs = NotAnApp.IsMatch(wanted);
        var best = int.MaxValue;
        var picks = new List<int>();
        for (var i = 0; i < names.Count; i++)
        {
            var normalized = Normalize(names[i]);
            if (Rank(wanted, normalized) is not int rank) continue;
            if (!askedForDocs && NotAnApp.IsMatch(normalized)) rank += BelowEveryApp;
            if (rank > maxRank) continue;
            if (rank > best) continue;
            if (rank < best) { best = rank; picks.Clear(); }
            picks.Add(i);
        }
        if (picks.Count == 0) return new None();
        if (picks.Count == 1) return new One(picks[0]);
        var spelled = picks.Where(i => string.Equals(names[i], asked.Trim(), StringComparison.OrdinalIgnoreCase)).ToList();
        if (spelled.Count == 1) return new One(spelled[0]);
        var shortest = picks.OrderBy(i => names[i].Length).ThenBy(i => names[i], StringComparer.OrdinalIgnoreCase).ToList();
        var first = Normalize(names[shortest[0]]);
        var startsEach = shortest.Skip(1).All(i =>
        {
            var other = Normalize(names[i]);
            return names[i].Length > names[shortest[0]].Length && (other == first || other.StartsWith(first + " ", StringComparison.Ordinal));
        });
        return startsEach ? new One(shortest[0]) : new Ambiguous(shortest);
    }

    /// <summary>What `open` says when a name fits several apps, naming at most five.</summary>
    public static string AmbiguousMessage(string asked, IEnumerable<string> candidates) =>
        $"More than one app matches {asked}: {string.Join(", ", candidates.Take(5))}. Ask the person which one.";
}
