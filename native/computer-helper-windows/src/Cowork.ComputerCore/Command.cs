using System.Text.Json.Nodes;

namespace Cowork.ComputerCore;

public enum MouseButton { Left, Right, Middle }

/// <summary>
/// One structured command as the helper executes it. Electron main has already
/// mapped frame pixels to global coordinates with the frame's stored geometry;
/// scroll deltas stay in frame pixels, as the contract counts lines from them.
/// The same decoding, limits and messages as the Swift helper's Command.
/// </summary>
public abstract record Command
{
    public const int MaxText = 2000;
    public const int MaxWaitMs = 10_000;
    public const int MaxOpen = 200;

    public sealed record Move(double X, double Y) : Command;
    public sealed record Click(double X, double Y, MouseButton Button, int Count) : Command;
    public sealed record Drag(double X1, double Y1, double X2, double Y2) : Command;
    public sealed record Scroll(double X, double Y, int Dx, int Dy) : Command;
    public sealed record Type(string Text) : Command;
    public sealed record Press(IReadOnlyList<string> Keys) : Command
    {
        public bool Equals(Press? other) => other is not null && Keys.SequenceEqual(other.Keys);
        public override int GetHashCode() => Keys.Count;
    }
    public sealed record Wait(int Ms) : Command;
    public sealed record Open(string Target) : Command;
    public sealed record ElPress(int N) : Command;
    public sealed record ElFocus(int N) : Command;
    public sealed record ElType(int N, string Text) : Command;
    /// <summary>v1.11 (ENG-5836, the background lane): the value set by UI Automation only: no focus, no click, no keys.</summary>
    public sealed record ElSet(int N, string Text) : Command;

    public sealed class DecodeError(string message) : Exception(message);

    /// <summary>Decodes one command object. Errors read as `bad_command`.</summary>
    public static Command Decode(JsonObject raw)
    {
        double Num(string k) => Json.Number(raw[k]) ?? throw new DecodeError($"{k} must be a number");
        int Int(string k)
        {
            var v = Num(k);
            if (v != Math.Round(v)) throw new DecodeError($"{k} must be an integer");
            return (int)v;
        }
        string Str(string k, int max)
        {
            var s = Json.Str(raw[k]) ?? throw new DecodeError($"{k} must be a string");
            if (Json.Characters(s) > max) throw new DecodeError($"{k} is longer than {max} characters");
            return s;
        }
        var op = Json.Str(raw["op"]) ?? throw new DecodeError("op is required");
        switch (op)
        {
            case "move": return new Move(Num("x"), Num("y"));
            case "click":
            {
                var b = raw["button"] is null ? "left" : Json.Str(raw["button"]) ?? "";
                MouseButton button = b switch
                {
                    "left" => MouseButton.Left,
                    "right" => MouseButton.Right,
                    "middle" => MouseButton.Middle,
                    _ => throw new DecodeError("button must be left, right or middle"),
                };
                var count = raw["count"] is null ? 1 : Int("count");
                if (count < 1 || count > 3) throw new DecodeError("count must be 1 to 3");
                return new Click(Num("x"), Num("y"), button, count);
            }
            case "drag": return new Drag(Num("x1"), Num("y1"), Num("x2"), Num("y2"));
            case "scroll": return new Scroll(Num("x"), Num("y"), Int("dx"), Int("dy"));
            case "type": return new Type(Str("text", MaxText));
            case "press":
            {
                if (raw["keys"] is not JsonArray arr || arr.Count == 0 || arr.Count > 6 || arr.Any(k => Json.Str(k) is null))
                    throw new DecodeError("keys must be a list of 1 to 6 key names");
                var keys = new List<string>();
                foreach (var k in arr)
                {
                    var name = Json.Str(k)!;
                    keys.Add(Keys.Normalize(name) ?? throw new DecodeError($"unknown key {name}"));
                }
                return new Press(keys);
            }
            case "wait":
            {
                var ms = Int("ms");
                if (ms < 0 || ms > MaxWaitMs) throw new DecodeError($"ms must be 0 to {MaxWaitMs}");
                return new Wait(ms);
            }
            case "open":
            {
                var t = Str("target", MaxOpen);
                if (t.Trim(' ').Length == 0) throw new DecodeError("target is empty");
                return new Open(t);
            }
            case "el_press": return new ElPress(Int("n"));
            case "el_focus": return new ElFocus(Int("n"));
            case "el_type": return new ElType(Int("n"), Str("text", MaxText));
            case "el_set": return new ElSet(Int("n"), Str("text", MaxText));
            default: throw new DecodeError($"unknown op {op}");
        }
    }

    /// <summary>The global points a pointer command acts at, for the self-target check.</summary>
    public IReadOnlyList<(double X, double Y)> Points => this switch
    {
        Click c => [(c.X, c.Y)],
        Scroll s => [(s.X, s.Y)],
        Drag d => [(d.X1, d.Y1), (d.X2, d.Y2)],
        _ => [],
    };
}
