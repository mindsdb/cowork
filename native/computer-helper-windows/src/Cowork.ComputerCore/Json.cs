using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Cowork.ComputerCore;

/// <summary>JSON in and out, the way the Swift helper reads NSNumber, String and Bool.</summary>
public static class Json
{
    static readonly JsonSerializerOptions Options = new() { WriteIndented = false };

    /// <summary>One message as a single line (no newline): dictionaries, lists, strings, numbers, bools and null.</summary>
    public static string Line(object? value) => JsonSerializer.Serialize(value, Options);

    public static JsonObject? ParseObject(string line)
    {
        try { return JsonNode.Parse(line) as JsonObject; } catch (JsonException) { return null; }
    }

    /// <summary>A JSON number, or null (a bool or a string is not one).</summary>
    public static double? Number(JsonNode? node)
    {
        if (node is JsonValue v && v.GetValueKind() == JsonValueKind.Number)
        {
            var d = v.GetValue<double>();
            return double.IsFinite(d) ? d : null;
        }
        return null;
    }

    public static int? Int(JsonNode? node)
    {
        var d = Number(node);
        if (d is null || d != Math.Round(d.Value) || Math.Abs(d.Value) > int.MaxValue) return null;
        return (int)d.Value;
    }

    public static string? Str(JsonNode? node) =>
        node is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : null;

    public static bool? Bool(JsonNode? node)
    {
        if (node is JsonValue v)
        {
            var k = v.GetValueKind();
            if (k == JsonValueKind.True) return true;
            if (k == JsonValueKind.False) return false;
        }
        return null;
    }

    /// <summary>Characters as Swift counts them (grapheme clusters).</summary>
    public static int Characters(string s) => new StringInfo(s).LengthInTextElements;

    /// <summary>The first <paramref name="n"/> characters (grapheme clusters).</summary>
    public static string Prefix(string s, int n)
    {
        if (n <= 0) return "";
        var info = new StringInfo(s);
        return info.LengthInTextElements <= n ? s : info.SubstringByTextElements(0, n);
    }

    /// <summary>Seconds since 1970, as `at` and `captured_at` carry.</summary>
    public static double EpochNow() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
}
