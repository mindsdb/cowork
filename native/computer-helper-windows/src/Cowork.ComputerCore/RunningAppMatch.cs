namespace Cowork.ComputerCore;

/// <summary>A running app with a window, as `target_app` is matched against it.</summary>
public sealed record RunningApp(string Name, string Bundle, string? Path);

/// <summary>
/// Which running app `target_app` names (observe, tabs, open). Main sends the
/// Start menu app's exe name when its id is a path to one, else its Start menu
/// name ("Word"); an AppUserModelID still works. In order: the app's name
/// exactly; its exe ("winword.exe" or "winword"); an AppUserModelID one of its
/// windows carries; its full exe path; then the Start menu matching's whole-word
/// ranks over the names ("Word" for "Microsoft Word"), the frontmost of a tie.
/// No prefix or misheard match here: a running "WordPad" never answers for "Word".
/// </summary>
public static class RunningAppMatch
{
    /// <param name="apps">Front to back.</param>
    /// <param name="appIdsOf">The AppUserModelIDs of an app's windows, read only when the earlier steps miss.</param>
    public static int? Pick(string query, IReadOnlyList<RunningApp> apps, Func<int, IEnumerable<string>> appIdsOf)
    {
        var raw = query.Trim();
        var q = raw.ToLowerInvariant();
        if (q.Length == 0 || apps.Count == 0) return null;
        int? First(Func<RunningApp, bool> test)
        {
            for (var i = 0; i < apps.Count; i++) if (test(apps[i])) return i;
            return null;
        }
        var squashed = q.Replace(" ", "");
        return First(a => a.Name.ToLowerInvariant() == q)
            ?? First(a => a.Bundle == q || a.Bundle == q + ".exe")
            ?? First(a => System.IO.Path.GetFileNameWithoutExtension(a.Bundle) == squashed)
            ?? FirstIndex(apps.Count, i => appIdsOf(i).Any(id => string.Equals(id, raw, StringComparison.OrdinalIgnoreCase)))
            ?? First(a => a.Path is { } p && string.Equals(p, raw, StringComparison.OrdinalIgnoreCase))
            ?? AppMatch.Find(raw, apps.Select(a => a.Name).ToList(), AppMatch.WholeWord) switch
            {
                AppMatch.One one => one.Index,
                AppMatch.Ambiguous several => several.Indexes.Min(),
                _ => null,
            };
    }

    static int? FirstIndex(int count, Func<int, bool> test)
    {
        for (var i = 0; i < count; i++) if (test(i)) return i;
        return null;
    }
}
