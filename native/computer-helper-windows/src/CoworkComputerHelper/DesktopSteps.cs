using System.Text.Json.Nodes;
using Cowork.ComputerCore;

namespace CoworkComputerHelper;

/// <summary>
/// Contract v1.12 on a PC: a virtual desktop Cowork makes for a task (Win+Ctrl+D, which also goes to
/// it) and that desktop removed (Win+Ctrl+F4, which closes the desktop that's shown). Windows gives
/// no public id for a desktop, so the answer has none, and main removes only while the desktop it
/// made is the one shown ({op: "remove", current: true}); anything else is refused.
/// </summary>
static class DesktopSteps
{
    static bool Supported() => Environment.OSVersion.Version.Major >= 10;

    static void Chord(Poster poster, string key)
    {
        string[] mods = ["win", "ctrl"];
        foreach (var m in mods) poster.Post(new OSEvent(OSEvent.EventKind.KeyDown, Key: m));
        poster.Post(new OSEvent(OSEvent.EventKind.KeyDown, Key: key));
        poster.Post(new OSEvent(OSEvent.EventKind.KeyUp, Key: key));
        foreach (var m in mods.Reverse()) poster.Post(new OSEvent(OSEvent.EventKind.KeyUp, Key: m));
    }

    public static Dictionary<string, object?> Run(JsonObject p, Poster poster)
    {
        var op = Json.Str(p["op"]);
        if (op is "switch" or "window") return new() { ["ok"] = false, ["error"] = "not_supported" };
        if (!Supported()) return new() { ["ok"] = false, ["error"] = "not_supported" };
        if (op == "create")
        {
            Chord(poster, "d");
            return new() { ["ok"] = true, ["space"] = null, ["via"] = "keys" };
        }
        if (op == "remove")
        {
            if (p["current"]?.GetValueKind() != System.Text.Json.JsonValueKind.True) return new() { ["ok"] = false, ["error"] = "not_current" };
            Chord(poster, "f4");
            return new() { ["ok"] = true, ["via"] = "keys" };
        }
        return new() { ["ok"] = false, ["error"] = "bad_command" };
    }
}
