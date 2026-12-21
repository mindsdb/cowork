using System.Diagnostics;
using Cowork.ComputerCore;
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
        // The thread fills a list of its own and hands it over only when it has finished: one that
        // runs past the timeout keeps writing to a list nobody reads, and nothing partial is cached.
        List<App>? read = null;
        var t = new Thread(() =>
        {
            var found = new List<App>();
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
                Volatile.Write(ref read, found);
            }
            catch (Exception e) { Out.Log($"start menu apps unreadable: {e.GetType().Name}"); }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
        if (!t.Join(TimeSpan.FromSeconds(10)) || Volatile.Read(ref read) is not { } complete)
        {
            Out.Log("start menu apps: no complete list; the last one stands");
            lock (Gate) return cached ?? [];
        }
        var list = complete.GroupBy(a => a.Id, StringComparer.OrdinalIgnoreCase).Select(g => g.First()).OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).ToList();
        lock (Gate)
        {
            cached = list;
            at = DateTime.UtcNow;
        }
        return list;
    }

    /// <summary>The app a name means (Cowork.ComputerCore.AppMatch: exact, first words, a whole word,
    /// apps before uninstallers and docs, the shorter of a family), or null. A name that fits several
    /// apps fails with the candidates, so the person can be asked which one.</summary>
    public static App? Find(string name)
    {
        var apps = List();
        return AppMatch.Find(name, apps.Select(a => a.Name).ToList()) switch
        {
            AppMatch.One one => apps[one.Index],
            AppMatch.Ambiguous several => throw new Failure("open_not_found", AppMatch.AmbiguousMessage(name.Trim(), several.Indexes.Select(i => apps[i].Name))),
            _ => null,
        };
    }

    /// <summary>Starts a Start menu app by its id, as the Start menu does.</summary>
    public static bool Launch(string id)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Contains('"')) return false;
        try
        {
            // One argument, however many spaces the id or path holds.
            var start = new ProcessStartInfo("explorer.exe") { UseShellExecute = false };
            start.ArgumentList.Add($"shell:AppsFolder\\{id}");
            Process.Start(start);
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
        // Live-eval harness only: it opens nothing but the apps it started.
        if (Executor.Harness.IsOn && !Executor.Harness.Allows(Apps.Find(t)?.Pid))
            throw new Failure("harness_blocked", $"{t} isn't an app the test harness started.");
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
            try
            {
                var start = new ProcessStartInfo("explorer.exe") { UseShellExecute = false };
                start.ArgumentList.Add(folder);
                Process.Start(start);
            }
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
