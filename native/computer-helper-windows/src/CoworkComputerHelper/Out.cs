using Cowork.ComputerCore;

namespace CoworkComputerHelper;

/// <summary>Newline-delimited JSON to Electron main on stdout, written whole under a lock.</summary>
static class Out
{
    static readonly object Lock = new();
    static readonly Stream Stdout = Console.OpenStandardOutput();
    static readonly Stream Stderr = Console.OpenStandardError();

    public static void Write(Dictionary<string, object?> message)
    {
        byte[] bytes;
        try { bytes = System.Text.Encoding.UTF8.GetBytes(Json.Line(message) + "\n"); }
        catch (Exception) { Log("could not encode a message"); return; }
        lock (Lock)
        {
            try { Stdout.Write(bytes); Stdout.Flush(); } catch (IOException) { }
        }
    }

    public static void Respond(object id, Dictionary<string, object?> result) =>
        Write(new() { ["id"] = id, ["ok"] = true, ["result"] = result });

    public static void Fail(object id, string code, string message) =>
        Write(new() { ["id"] = id, ["ok"] = false, ["error"] = code, ["message"] = message });

    public static void Event(string name, Dictionary<string, object?>? fields = null)
    {
        var o = fields ?? new Dictionary<string, object?>();
        o["event"] = name;
        Write(o);
    }

    /// <summary>Diagnostics go to stderr, which main logs. Never a frame, a value or a typed text.</summary>
    public static void Log(string line)
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes($"[computer-helper] {line}\n");
        lock (Lock)
        {
            try { Stderr.Write(bytes); Stderr.Flush(); } catch (IOException) { }
        }
    }
}
