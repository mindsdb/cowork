namespace Cowork.ComputerCore;

/// <summary>
/// Whether the tab switch's fallback click (the tab took neither Select nor
/// Invoke) may go: not while a stop is pending, and only on a point the
/// browser's own window holds, never Cowork's or another app's.
/// </summary>
public static class TabClick
{
    /// <returns>Null when it may click; else the failure (code, message).</returns>
    public static (string Code, string Message)? Refusal(bool stopPending, int? pidAtPoint, int browserPid, IReadOnlySet<int> ownerPids)
    {
        if (stopPending) return ("stopped", "Stopped by the person.");
        if (pidAtPoint is { } p && ownerPids.Contains(p)) return ("self_target", "That point is on a Cowork window.");
        if (pidAtPoint != browserPid) return ("element_missing", "Something covers that tab, so it wasn't clicked.");
        return null;
    }
}
