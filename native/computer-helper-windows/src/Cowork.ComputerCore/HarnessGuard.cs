namespace Cowork.ComputerCore;

/// <summary>
/// Test-harness only (live evals on a real machine): with COWORK_HARNESS_ALLOW_PIDS set to the
/// harness's own app PIDs plus the app under test ("123,456"), the helper posts no key, typing,
/// paste, click or scroll unless the app in front is one of them; the step fails `harness_blocked`
/// and the case aborts. Unset (every install, the product): no guard. Same as the Mac helper's.
/// </summary>
public sealed record HarnessGuard(IReadOnlySet<int>? Allowed)
{
    public const string EnvKey = "COWORK_HARNESS_ALLOW_PIDS";

    /// <summary>Nil or blank: off. Set but with no PID in it: allows nothing.</summary>
    public static HarnessGuard From(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return new HarnessGuard((IReadOnlySet<int>?)null);
        var pids = value.Split([',', ' '], StringSplitOptions.RemoveEmptyEntries)
            .Select(s => int.TryParse(s, out var p) ? p : 0).Where(p => p > 0).ToHashSet();
        return new HarnessGuard(pids);
    }

    public bool IsOn => Allowed is not null;

    /// <summary>Whether an input event may go out with `front` in front (null: can't tell, so no).</summary>
    public bool Allows(int? front) => Allowed is null || (front is { } f && Allowed.Contains(f));
}
