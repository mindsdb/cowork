namespace Cowork.ComputerCore;

/// <summary>
/// The shapes of the helper's answers (src/main/__fixtures__/computer-contract):
/// built here, in one place, so a test can hold them to the shared fixtures.
/// The helper's observe answer is the bridge's minus `ok`, plus `capture` and
/// `geometry` in the frame, which main keeps for itself.
/// </summary>
public static class Contract
{
    public static Dictionary<string, object?> App(string name, string bundle, int pid) =>
        new() { ["app"] = name, ["bundle"] = bundle, ["pid"] = pid };

    public static Dictionary<string, object?> Observe(Dictionary<string, object?>? frontmost) => new()
    {
        ["frontmost"] = frontmost, ["frame"] = null, ["elements"] = null, ["pointer"] = null, ["frames_held"] = null,
    };

    public static Dictionary<string, object?> Frame(int seq, int capture, double capturedAt, int width, int height, DisplayGeometry g,
        bool changed, int[]? changedRect, string? jpegB64) => new()
    {
        ["seq"] = seq, ["captured_at"] = capturedAt, ["width"] = width, ["height"] = height, ["display"] = g.Id,
        ["changed"] = changed, ["capture"] = capture, ["changed_rect"] = changedRect, ["jpeg_b64"] = jpegB64,
        ["geometry"] = g.GeometryJson(),
    };

    public static Dictionary<string, object?> Elements(string tableId, bool truncated, string app, string bundle, int pid,
        IEnumerable<ElementItem> items, ReadText? text = null, IReadOnlyList<string>? otherWindows = null)
    {
        var output = new Dictionary<string, object?>
        {
            ["table_id"] = tableId, ["truncated"] = truncated, ["app"] = app, ["bundle"] = bundle, ["pid"] = pid,
            ["items"] = items.Select(i => i.Json()).ToList(),
        };
        if (text is not null) output["text"] = text.Json();
        // Contract v1.7: the app's other windows, by title only (the read is of the one in front).
        if (otherWindows is { Count: > 0 }) output["other_windows"] = otherWindows.ToList();
        return output;
    }

    public static Dictionary<string, object?> Held(string reason, double since) => new() { ["reason"] = reason, ["since"] = since };

    public static Dictionary<string, object?> Point(double x, double y) => new() { ["x"] = x, ["y"] = y };
}
