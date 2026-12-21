namespace Cowork.ComputerCore;

/// <summary>
/// The one rule for every step on a table's app (the Swift helper's
/// FrontRule): it is in front before anything reaches it. A real click lands
/// on whatever window is on top, and keys and typing go to the foreground
/// window, so a step on an app behind Cowork would reach Cowork (or nothing).
/// </summary>
public static class FrontRule
{
    /// <summary>How long activation may take.</summary>
    public const int ActivateTimeoutMs = 1500;
    /// <summary>After a real activation, for its window to take the keyboard.</summary>
    public const int SettleMs = 300;
    /// <summary>How often the foreground is read while waiting.</summary>
    public const int PollMs = 50;

    /// <summary>The error a batch gets when its table's app won't come to the front.</summary>
    public const string NotFront = "not_front";

    public enum Outcome { Front, Failed, Stopped }

    /// <summary>Whether a batch must have its table's app in front: anything but waiting and opening an app.</summary>
    public static bool NeedsFront(IEnumerable<Command> commands) =>
        commands.Any(c => c is not Command.Wait and not Command.Open and not Command.ElSet);

    /// <summary>One poll while waiting: a pending stop ends it first, then the app in front, then the deadline; null keeps waiting.</summary>
    public static Outcome? Poll(bool front, bool stopPending, bool timedOut) =>
        stopPending ? Outcome.Stopped : front ? Outcome.Front : timedOut ? Outcome.Failed : null;

    /// <summary>A batch's results when its app didn't come up: the first fails, the rest are skipped. Nothing acted.</summary>
    public static List<Dictionary<string, object?>> Refused(Outcome outcome, int count, string appName) =>
        Enumerable.Range(0, count).Select(i => i == 0
            ? outcome == Outcome.Stopped
                ? new Dictionary<string, object?> { ["i"] = 0, ["ok"] = false, ["error"] = "stopped", ["message"] = "Stopped before this step." }
                : new Dictionary<string, object?> { ["i"] = 0, ["ok"] = false, ["error"] = NotFront, ["message"] = $"I couldn't bring {appName} to the front." }
            : new Dictionary<string, object?> { ["i"] = i, ["ok"] = false, ["error"] = "skipped" }).ToList();
}
