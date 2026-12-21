// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
using System.Diagnostics;
using System.Text.Json.Nodes;
using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

sealed class Failure(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// Runs one act batch: strictly in order, one command at a time. The first
/// failure stops the batch and the rest read as `skipped`; a stop (Esc twice,
/// a takeover, /stop) ends it between events and releases what is held.
/// Element commands use UI Automation patterns first and fall back to real
/// input at the element's centre. `via` keeps the contract's names
/// (ax-press, ax-focus, ax-insert, hid-events) for parity with the Mac.
/// </summary>
sealed class Executor(IReadOnlySet<int> ownerPids, Poster poster)
{
    readonly HeldInput held = new();
    public Func<StopState?> StopState { get; set; } = () => null;
    public Func<ElementTableStore<Uia.Node>> Tables { get; set; } = () => new();
    public Func<bool> WidgetFocused { get; set; } = () => false;
    public Poster Poster => poster;
    readonly object injectLock = new();
    /// <summary>Live-eval harness only (COWORK_HARNESS_ALLOW_PIDS; unset in every install, so it allows everything):
    /// no input, activation, opening or window change on an app the harness didn't start.</summary>
    internal static readonly HarnessGuard Harness = HarnessGuard.From(Environment.GetEnvironmentVariable(HarnessGuard.EnvKey));
    readonly HarnessGuard harnessGuard = Harness;
    double lastInjected;

    public double LastInjectedAt { get { lock (injectLock) return lastInjected; } }

    public (List<Dictionary<string, object?>> Results, string? Stopped) Run(JsonArray raw, string? tableId, List<double[]> forbidden)
    {
        var results = new List<Dictionary<string, object?>>();
        string? stopped = null;
        var failed = false;
        // The table's app in front first (FrontRule): a step never lands on whatever is on top.
        var decoded = raw.OfType<JsonObject>().Select(TryDecode).OfType<Command>().ToList();
        // Live-eval harness only: nothing at all on an app it didn't start.
        if (harnessGuard.IsOn && tableId is not null && Tables().PidOf(tableId) is { } guarded && !harnessGuard.Allows(guarded))
            return (Enumerable.Range(0, raw.Count).Select(i => i == 0
                ? new Dictionary<string, object?> { ["i"] = 0, ["ok"] = false, ["error"] = "harness_blocked", ["message"] = "That app isn't one the test harness started." }
                : new Dictionary<string, object?> { ["i"] = i, ["ok"] = false, ["error"] = "skipped" }).ToList(), null);
        if (tableId is not null && Tables().PidOf(tableId) is { } pid && FrontRule.NeedsFront(decoded))
        {
            var front = BringToFront(pid);
            if (front != FrontRule.Outcome.Front)
                return (FrontRule.Refused(front, raw.Count, Apps.Info(pid).Name is { Length: > 0 } name ? name : "the app"),
                    front == FrontRule.Outcome.Stopped ? StopState()?.Raw() ?? Cowork.ComputerCore.StopState.StopRequest.Raw() : null);
        }
        for (var i = 0; i < raw.Count; i++)
        {
            if (failed)
            {
                results.Add(new() { ["i"] = i, ["ok"] = false, ["error"] = "skipped" });
                continue;
            }
            if (StopState() is { } s)
            {
                stopped = s.Raw();
                failed = true;
                results.Add(new() { ["i"] = i, ["ok"] = false, ["error"] = "stopped", ["message"] = "Stopped before this step." });
                continue;
            }
            try
            {
                if (raw[i] is not JsonObject obj) throw new Command.DecodeError("op is required");
                var cmd = Command.Decode(obj);
                var r = Execute(cmd, tableId, forbidden);
                r["i"] = i;
                r["ok"] = true;
                r["at"] = Json.EpochNow();
                results.Add(r);
            }
            catch (Failure f)
            {
                if (f.Code == "stopped") stopped = StopState()?.Raw() ?? Cowork.ComputerCore.StopState.StopRequest.Raw();
                results.Add(new() { ["i"] = i, ["ok"] = false, ["error"] = f.Code, ["message"] = f.Message });
                failed = true;
            }
            catch (Command.DecodeError e)
            {
                results.Add(new() { ["i"] = i, ["ok"] = false, ["error"] = "bad_command", ["message"] = e.Message });
                failed = true;
            }
            catch (Exception e)
            {
                results.Add(new() { ["i"] = i, ["ok"] = false, ["error"] = "bad_command", ["message"] = e.Message });
                failed = true;
            }
        }
        ReleaseAll();
        return (results, stopped);
    }

    static Command? TryDecode(JsonObject o)
    {
        try { return Command.Decode(o); } catch (Command.DecodeError) { return null; }
    }

    /// <summary>The app whose window is in the foreground (a UWP frame's real app).</summary>
    static int? ForegroundPid()
    {
        var h = GetForegroundWindow();
        if (h == IntPtr.Zero) return null;
        var root = GetAncestor(h, GA_ROOT);
        return Apps.ResolvedPid(root == IntPtr.Zero ? h : root);
    }

    /// <summary>
    /// Brings `pid`'s front window up (Apps.Foreground) and waits until its app has the
    /// foreground, polling every FrontRule.PollMs for at most FrontRule.ActivateTimeoutMs, a
    /// pending stop ending it. After a real activation its window gets FrontRule.SettleMs to take
    /// the keyboard, so the first key isn't lost or sent to the app before.
    /// </summary>
    FrontRule.Outcome BringToFront(int pid)
    {
        if (StopState() is not null) return FrontRule.Outcome.Stopped;
        if (ForegroundPid() == pid) return FrontRule.Outcome.Front;
        if (!harnessGuard.Allows(pid)) return FrontRule.Outcome.Failed;
        if (Apps.FrontWindow(pid) is not { } win) return FrontRule.Outcome.Failed;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Apps.Foreground(win.Hwnd, poster);
        FrontRule.Outcome? got;
        while ((got = FrontRule.Poll(ForegroundPid() == pid, StopState() is not null, clock.ElapsedMilliseconds >= FrontRule.ActivateTimeoutMs)) is null)
            Thread.Sleep(FrontRule.PollMs);
        if (got != FrontRule.Outcome.Front) return got.Value;
        for (var waited = 0; waited < FrontRule.SettleMs; waited += FrontRule.PollMs)
        {
            if (StopState() is not null) return FrontRule.Outcome.Stopped;
            Thread.Sleep(FrontRule.PollMs);
        }
        return StopState() is not null ? FrontRule.Outcome.Stopped : FrontRule.Outcome.Front;
    }

    /// <summary>Lets go of every held key and button.</summary>
    public void ReleaseAll()
    {
        foreach (var e in held.ReleaseAll())
        {
            try { poster.Post(e); } catch (Exception) { }
        }
    }

    static Dictionary<string, object?> Via(string via, object? observed = null) => new() { ["via"] = via, ["observed"] = observed };

    Dictionary<string, object?> Execute(Command cmd, string? tableId, List<double[]> forbidden)
    {
        switch (cmd)
        {
            case Command.Wait w:
                Sleep(w.Ms);
                return Via("wait");
            case Command.Open o:
                Opener.Open(o.Target, poster);
                return Via("open");
            case Command.ElPress or Command.ElFocus or Command.ElType or Command.ElSet:
                if (cmd is Command.ElType) RequireWidgetUnfocused();
                return Element(cmd, tableId, forbidden);
            case Command.Type t:
                RequireWidgetUnfocused();
                if (ChordRefusal.TypingRefused(held.Keys)) throw new Failure("refused_chord", "Text is not typed while cmd or ctrl is held.");
                RequireNotSelfFront();
                RequireFrontNotElevated();
                Post(EventPlanner.Plan(t));
                return Via("hid-events");
            case Command.Press p:
                if (ChordRefusal.IsRefused(p.Keys))
                    throw new Failure("refused_chord", "That key combination locks, logs out or force-quits, so it is never sent.");
                if (p.Keys.Any(Keys.Unpostable.Contains)) throw new Failure("bad_command", "That key cannot be pressed.");
                RequireWidgetUnfocused();
                RequireNotSelfFront();
                RequireFrontNotElevated();
                Post(EventPlanner.Plan(p));
                return Via("hid-events");
            default:
                if (cmd is not Command.Move) RequireWidgetUnfocused();
                foreach (var (x, y) in cmd.Points) RequireNotSelf(x, y, forbidden);
                Post(EventPlanner.Plan(cmd));
                return Via("hid-events");
        }
    }

    void RequireWidgetUnfocused()
    {
        if (WidgetFocused()) throw new Failure("self_target", "The Cowork widget has the keyboard; nothing is typed or clicked until it lets go.");
    }

    void RequireNotSelfFront()
    {
        if (Apps.Frontmost() is { } f && ownerPids.Contains(f.Pid))
            throw new Failure("self_target", "Cowork is in front; it never types into its own windows.");
    }

    static void RequireNotElevated(int pid)
    {
        if (Apps.BlockedByElevation(pid)) throw new Failure("permission_missing", Apps.ElevatedMessage);
    }

    static void RequireFrontNotElevated()
    {
        if (Apps.Frontmost() is { } f) RequireNotElevated(f.Pid);
    }

    void RequireNotSelf(double x, double y, List<double[]> forbidden)
    {
        if (forbidden.Any(r => r.Length == 4 && x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3]))
            throw new Failure("self_target", "That point is on the Cowork widget.");
        var pid = Apps.PidAt(x, y);
        if (pid is { } p && ownerPids.Contains(p)) throw new Failure("self_target", "That point is on a Cowork window.");
        if (!Displays.OnAny(x, y)) throw new Failure("off_screen", "That point is not on any display.");
        if (pid is { } q) RequireNotElevated(q);
    }

    void Sleep(int ms)
    {
        var left = ms;
        while (left > 0)
        {
            if (StopState() is not null) throw new Failure("stopped", "Stopped while waiting.");
            var step = Math.Min(left, 50);
            Thread.Sleep(step);
            left -= step;
        }
    }

    void Post(List<OSEvent> events)
    {
        foreach (var e in events)
        {
            if (StopState() is not null)
            {
                ReleaseAll();
                throw new Failure("stopped", "Stopped by the person.");
            }
            if (e.Kind == OSEvent.EventKind.Sleep)
            {
                Sleep(e.Ms);
                continue;
            }
            // Live-eval harness only (COWORK_HARNESS_ALLOW_PIDS; unset in the product): no input to an app it didn't start.
            if (harnessGuard.IsOn && !harnessGuard.Allows(Apps.Frontmost()?.Pid))
            {
                ReleaseAll();
                throw new Failure("harness_blocked", "The app in front isn't one the test harness started.");
            }
            try { poster.Post(e); }
            catch (Exception)
            {
                ReleaseAll();
                throw new Failure("permission_missing", "The event could not be posted.");
            }
            lock (injectLock) lastInjected = Json.EpochNow();
            held.Note(e);
        }
    }

    Dictionary<string, object?> Element(Command cmd, string? tableId, List<double[]> forbidden)
    {
        var n = cmd switch { Command.ElPress p => p.N, Command.ElFocus f => f.N, Command.ElType t => t.N, Command.ElSet v => v.N, _ => 0 };
        var store = Tables();
        if (tableId is null || store.Lookup(tableId, n) is not { } entry)
            throw new Failure("element_missing", $"No element #{n} in that table; observe again.");
        if (ownerPids.Contains(entry.Snapshot.Pid)) throw new Failure("self_target", "That element is in Cowork.");
        // A terminal's output is read, never pressed or typed into (contract v1.7).
        if (entry.Item.Role == TerminalText.Role) throw new Failure("element_disabled", TerminalText.ReadOnly);
        RequireNotElevated(entry.Snapshot.Pid);
        var el = entry.Ref.El;
        // An element off screen in a scrolled list is scrolled to first, then read again.
        if (entry.Ref.ScrollItemAvailable && entry.Ref.Offscreen) Uia.ScrollIntoView(el);
        var nowNode = Uia.Refresh(el);
        var now = nowNode?.Snapshot();
        if (now is not null && entry.Snapshot.Role == "tab") now = now with { Role = "tab" };
        if (ElementCheck.Changed(entry.Snapshot, now) is { } why) throw new Failure("stale_target", why);
        if (now?.Center is not { } c || nowNode is null) throw new Failure("stale_target", "The element is gone.");
        void ClickCenter()
        {
            RequireNotSelf(c.X, c.Y, forbidden);
            Post(EventPlanner.Plan(new Command.Click(c.X, c.Y, MouseButton.Left, 1)));
        }
        switch (cmd)
        {
            case Command.ElPress:
                if (!now.Enabled) throw new Failure("element_disabled", "That element is disabled.");
                if (nowNode.IsText && Uia.Focus(el)) return Via("ax-focus");
                if (nowNode.InvokeAvailable && Uia.Invoke(el)) return Via("ax-press");
                if (nowNode.ToggleAvailable && Uia.Toggle(el)) return Via("ax-press");
                if (nowNode.SelectionItemAvailable && Uia.Select(el)) return Via("ax-press");
                if (nowNode.ExpandAvailable && Uia.ExpandOrCollapse(el)) return Via("ax-press");
                ClickCenter();
                return Via("hid-events");
            case Command.ElFocus:
                if (Uia.Focus(el)) return Via("ax-focus");
                ClickCenter();
                return Via("hid-events");
            case Command.ElSet v:
                // The background lane: the value by UI Automation, or nothing. Never the focus, the pointer or keys.
                if (!now.Enabled) throw new Failure("element_disabled", "That element is disabled.");
                if (!Uia.CanSetValue(el) || !Uia.SetValue(el, v.Text)) throw new Failure("not_settable", "That field can't be set without using the screen.");
                return Via("ax-set", new Dictionary<string, object?> { ["value"] = ElementNaming.Capped(Uia.CurrentText(el) ?? v.Text) });
            case Command.ElType t:
            {
                if (!now.Enabled) throw new Failure("element_disabled", "That element is disabled.");
                if (!Uia.Focus(el)) ClickCenter();
                if (Insert(t.Text, nowNode) is { } after)
                    return Via("ax-insert", new Dictionary<string, object?> { ["value"] = ElementNaming.Capped(after) });
                // Keys go to whatever is in front: only when that is the element's app.
                if (Native.GetAncestor(Native.GetForegroundWindow(), Native.GA_ROOT) is var fg && Apps.ResolvedPid(fg) != now.Pid)
                {
                    var root = Apps.WindowsOf(now.Pid).FirstOrDefault();
                    if (root is not null) Apps.Foreground(root.Hwnd, poster);
                    Uia.Focus(el);
                }
                var clock = Stopwatch.StartNew();
                while (Apps.Frontmost()?.Pid != now.Pid && clock.Elapsed.TotalSeconds < 0.8) Thread.Sleep(20);
                if (Apps.Frontmost()?.Pid != now.Pid)
                    throw new Failure("stale_target", "The element's app is not in front, so typing would reach another app.");
                Post(EventPlanner.Plan(new Command.Type(t.Text)));
                return Via("hid-events");
            }
            default:
                throw new Failure("bad_command", "Not an element command.");
        }
    }

    /// <summary>Sets the field's value to what it held plus `text` and reads it back; null when it can't.</summary>
    static string? Insert(string text, Uia.Node node)
    {
        if (text.Length == 0 || node.Password || !Uia.CanSetValue(node.El)) return null;
        // el_type replaces what the field holds, as the Mac does by selecting all of it first: the
        // select-all key press sent before it can miss, and the old value must not stay in front.
        if (!Uia.SetValue(node.El, text)) return null;
        for (var i = 0; i < 30; i++)
        {
            if (Uia.CurrentText(node.El) is { } after && after.Contains(text, StringComparison.Ordinal)
                && after.Length <= text.Length + 2) return after;
            Thread.Sleep(10);
        }
        return null;
    }
}
