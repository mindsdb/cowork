using System.Diagnostics;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>The Start menu's apps (shell:AppsFolder): names and AppUserModelIDs or paths, read on an STA thread, cached 10 minutes.</summary>
static class StartApps
{
    public sealed record App(string Name, string Id);

    static List<App>? cached;
    static DateTime at = DateTime.MinValue;
    static readonly object Gate = new();

    public static List<App> List()
    {
        lock (Gate)
        {
            if (cached is not null && DateTime.UtcNow - at < TimeSpan.FromMinutes(10)) return cached;
        }
        var found = new List<App>();
        var t = new Thread(() =>
        {
            try
            {
                var type = Type.GetTypeFromProgID("Shell.Application");
                if (type is null) return;
                dynamic shell = Activator.CreateInstance(type)!;
                dynamic folder = shell.NameSpace("shell:AppsFolder");
                foreach (dynamic item in folder.Items())
                {
                    string name = item.Name;
                    string id = item.Path;
                    if (!string.IsNullOrWhiteSpace(name) && !string.IsNullOrWhiteSpace(id)) found.Add(new App(name, id));
                }
            }
            catch (Exception e) { Out.Log($"start menu apps unreadable: {e.GetType().Name}"); }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
        t.Join(TimeSpan.FromSeconds(10));
        var list = found.GroupBy(a => a.Id, StringComparer.OrdinalIgnoreCase).Select(g => g.First()).OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).ToList();
        lock (Gate)
        {
            cached = list;
            at = DateTime.UtcNow;
        }
        return list;
    }

    static string Squash(string s) => new(s.ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());

    /// <summary>The app a name means: exactly, then ignoring spaces and punctuation, then by its first word(s).</summary>
    public static App? Find(string name)
    {
        var apps = List();
        var q = name.Trim();
        return apps.FirstOrDefault(a => string.Equals(a.Name, q, StringComparison.OrdinalIgnoreCase))
            ?? apps.FirstOrDefault(a => Squash(a.Name) == Squash(q))
            ?? apps.FirstOrDefault(a => a.Name.StartsWith(q + " ", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Starts a Start menu app by its id, as the Start menu does.</summary>
    public static bool Launch(string id)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Contains('"')) return false;
        try
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"shell:AppsFolder\\{id}") { UseShellExecute = false });
            return true;
        }
        catch (Exception) { return false; }
    }
}

/// <summary>The `open` command: an https:// or mailto: link, a running or installed app, or a folder.</summary>
static class Opener
{
    public static void Open(string target, Poster poster)
    {
        var t = target.Trim(' ');
        var lower = t.ToLowerInvariant();
        if (lower.Contains(':'))
        {
            if (!(lower.StartsWith("https://", StringComparison.Ordinal) || lower.StartsWith("mailto:", StringComparison.Ordinal))
                || !Uri.TryCreate(t, UriKind.Absolute, out _))
                throw new Failure("bad_command", "Only https:// and mailto: links open.");
            if (ShellExecuteW(IntPtr.Zero, "open", t, null, null, SW_SHOWNORMAL).ToInt64() <= 32)
                throw new Failure("open_not_found", $"{t} could not be opened.");
            return;
        }
        if (Apps.Find(t) is { } running && Apps.FrontWindow(running.Pid) is { } win)
        {
            if (Apps.BlockedByElevation(running.Pid)) throw new Failure("permission_missing", Apps.ElevatedMessage);
            Apps.Foreground(win.Hwnd, poster);
            return;
        }
        if (StartApps.Find(t) is { } app)
        {
            if (!StartApps.Launch(app.Id)) throw new Failure("open_not_found", $"{t} could not be opened.");
            return;
        }
        if (Folder(t) is { } folder)
        {
            try { Process.Start(new ProcessStartInfo("explorer.exe", $"\"{folder}\"") { UseShellExecute = false }); }
            catch (Exception) { throw new Failure("open_not_found", $"{t} could not be opened."); }
            return;
        }
        throw new Failure("open_not_found", $"Nothing called {t} was found on this PC.");
    }

    /// <summary>A folder by name in the home folder, the Desktop or Documents ("~/" allowed, never "..").</summary>
    public static string? Folder(string name)
    {
        if ((name.Contains('/') || name.Contains('\\')) && !name.StartsWith("~/", StringComparison.Ordinal)) return null;
        var relative = name.StartsWith("~/", StringComparison.Ordinal) ? name[2..] : name;
        if (relative.Contains("..") || relative.Contains('/') || relative.Contains('\\') || relative.Length == 0) return null;
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        foreach (var dir in new[] { home, Environment.GetFolderPath(Environment.SpecialFolder.Desktop), Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments) })
        {
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
            try
            {
                var hit = Directory.EnumerateDirectories(dir).FirstOrDefault(d => string.Equals(Path.GetFileName(d), relative, StringComparison.OrdinalIgnoreCase));
                if (hit is not null) return hit;
            }
            catch (Exception) { }
        }
        return null;
    }
}
