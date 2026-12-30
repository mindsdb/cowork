using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>A queue that runs its work one item at a time on its own (MTA) thread.</summary>
sealed class SerialQueue
{
    readonly BlockingCollection<Action> work = [];

    public SerialQueue(string name)
    {
        var t = new Thread(() =>
        {
            foreach (var a in work.GetConsumingEnumerable())
            {
                try { a(); } catch (Exception e) { Out.Log($"{name}: {e.GetType().Name}"); }
            }
        }) { IsBackground = true, Name = name };
        t.SetApartmentState(ApartmentState.MTA);
        t.Start();
    }

    public void Async(Action a) => work.Add(a);

    public void Sync(Action a)
    {
        using var done = new ManualResetEventSlim();
        work.Add(() => { try { a(); } finally { done.Set(); } });
        done.Wait();
    }
}

/// <summary>
/// CoworkComputerHelper for Windows: Electron main's hands and eyes on the PC,
/// a drop-in for the Swift helper. The same protocol: newline-delimited JSON,
/// requests {id, method, params}; responses {id, ok: true, result} or
/// {id, ok: false, error, message}; unsolicited events {event: ...} (ready,
/// talk_down, talk_up, stopped, escape_key). It exits when stdin closes.
/// Windows-only method: tabs.
/// </summary>
sealed class Helper
{
    public const int ProtocolVersion = 1;

    readonly HashSet<int> ownerPids;
    readonly Capturer capturer = new();
    readonly Executor executor;
    readonly InputWatch watch = new();
    readonly Poster poster = new();

    readonly object stateLock = new();
    readonly StopLatch stop = new();
    bool acting;
    bool mainBusy;
    bool mainArmed;
    bool widgetFocused;
    readonly ConfirmGrace confirmGrace = new();
    readonly ElementTableStore<Uia.Node> tables = new(8);

    readonly SerialQueue observeQueue = new("cowork.observe");
    readonly SerialQueue actQueue = new("cowork.act");

    public Helper(HashSet<int> owners)
    {
        ownerPids = owners;
        executor = new Executor(owners, poster)
        {
            StopState = () => StopNow,
            WidgetFocused = () => { lock (stateLock) return widgetFocused; },
            Tables = () => { lock (stateLock) return tables; },
        };
    }

    static double Uptime() => Environment.TickCount64 / 1000.0;

    StopState? StopNow { get { lock (stateLock) return stop.Pending; } }
    bool Busy { get { lock (stateLock) return acting || mainBusy; } }
    bool Armed { get { lock (stateLock) return mainArmed; } }
    bool BusyActing { get { lock (stateLock) return acting; } }

    public void SetStop(StopState s, bool announce = true)
    {
        bool fresh;
        lock (stateLock) fresh = stop.Set(s);
        if (fresh && announce) Out.Event("stopped", new() { ["reason"] = s.Raw() });
    }

    static Dictionary<string, object?> Permissions => new() { ["screen"] = true, ["accessibility"] = true };

    public void Start(string? combo)
    {
        watch.Busy = () => Busy;
        watch.Armed = () => Armed;
        watch.LastInjected = () => poster.LastPosted;
        watch.OnDecision = d =>
        {
            // Esc twice with nothing acting (a live call, pending voice work): main stops it all. No stop is latched,
            // so a later task never starts stopped.
            if (d == InputArbiter.Decision.Escape && !Busy) { Out.Event("stopped", new() { ["reason"] = StopState.Escape.Raw() }); return; }
            bool suspended;
            lock (stateLock) suspended = confirmGrace.Suspended(Uptime());
            if (StopGate.Latch(d, suspended) is { } s) SetStop(s);
        };
        watch.OnEscapeKey = () => Out.Event("escape_key");
        watch.OnTalk = (edge, via) => Out.Event(edge == TalkTracker.Edge.Down ? "talk_down" : "talk_up", new() { ["via"] = via });
        watch.Start();
        watch.Apply(combo ?? Shortcut.Fallback);
    }

    public Dictionary<string, object?> Status() => new()
    {
        ["version"] = ProtocolVersion,
        ["permissions"] = Permissions,
        ["displays"] = Displays.All().Select(Displays.Json).ToList(),
        ["tap"] = watch.Running,
        ["stop_controls"] = watch.Running,
        ["talk"] = watch.TalkVia,
        ["busy"] = Busy,
        ["mask"] = new Dictionary<string, object?>(),
        ["os"] = "win32",
    };

    static object IdOf(JsonNode? node) =>
        Json.Number(node) is { } d ? (d == Math.Round(d) ? (object)(long)d : d) : (object?)Json.Str(node) ?? "";

    public void Handle(string line)
    {
        var msg = Json.ParseObject(line);
        if (msg is null || msg["id"] is null || Json.Str(msg["method"]) is not { } method)
        {
            Out.Log("ignored a line that is not a request");
            return;
        }
        var id = IdOf(msg["id"]);
        var p = msg["params"] as JsonObject ?? new JsonObject();
        switch (method)
        {
            case "hello":
            case "status":
                Out.Respond(id, Status());
                break;
            case "set_confirm_pending":
                // While the confirm pill waits, and just after, reaching for it is its answer, not a takeover.
                lock (stateLock) confirmGrace.Set(Json.Bool(p["pending"]) ?? false, Uptime());
                Out.Respond(id, new());
                break;
            case "set_widget_focus":
                lock (stateLock) widgetFocused = Json.Bool(p["focused"]) ?? false;
                Out.Respond(id, new());
                break;
            case "last_injection":
                Out.Respond(id, new() { ["at"] = executor.LastInjectedAt, ["acting"] = BusyActing });
                break;
            case "request_permission":
                // Windows asks nothing of the helper: UI Automation, input and capture need no grant.
                Out.Respond(id, new() { ["permissions"] = Permissions });
                break;
            case "set_shortcut":
            {
                var combo = Json.Str(p["shortcut"]) ?? "";
                Task.Run(() => Out.Respond(id, watch.Apply(combo)));
                break;
            }
            case "set_busy":
                lock (stateLock) { mainBusy = Json.Bool(p["busy"]) ?? false; mainArmed = Json.Bool(p["armed"]) ?? false; }
                Out.Respond(id, new());
                break;
            case "stop":
                SetStop(StopState.StopRequest);
                Out.Respond(id, new() { ["stopped"] = true });
                break;
            case "windows":
                Task.Run(() => Guard(id, Windows));
                break;
            case "observe":
                observeQueue.Async(() => Guard(id, () => { Observe(id, p); return null; }));
                break;
            case "act":
                actQueue.Async(() => Guard(id, () => { Act(id, p); return null; }));
                break;
            case "tabs":
            {
                var app = Json.Str(p["app"]) ?? "";
                var op = Json.Str(p["op"]) == "switch" ? "switch" : "list";
                int w = Json.Int(p["window"]) ?? 0, t = Json.Int(p["tab"]) ?? 0;
                // A switch acts (it may click): on the act queue, after any act, under the stop.
                if (op == "switch") actQueue.Async(() => Guard(id, () => Tabs.Switch(app, w, t, poster, ownerPids, () => StopNow is not null)));
                else observeQueue.Async(() => Guard(id, () => Tabs.List(app)));
                break;
            }
            // Contract v1.10 (ENG-5836): a window step and a menu path by voice; they act, so on the act queue.
            case "window":
                actQueue.Async(() => Guard(id, () => WindowSteps.Run(p, ownerPids, poster)));
                break;
            case "menu":
                actQueue.Async(() => Guard(id, () => WindowSteps.Menu(p, ownerPids)));
                break;
            case "desktop":
                // Contract v1.12: a desktop made for a task (create), and only that one removed while shown.
                actQueue.Async(() => Guard(id, () => DesktopSteps.Run(p, poster)));
                break;
            default:
                Out.Fail(id, "bad_command", $"unknown method {method}");
                break;
        }
    }

    /// <summary>Runs a request; a result answers it, a Failure fails it, null means it answered itself.</summary>
    static void Guard(object id, Func<Dictionary<string, object?>?> run)
    {
        try
        {
            if (run() is { } result) Out.Respond(id, result);
        }
        catch (Failure f) { Out.Fail(id, f.Code, f.Message); }
        catch (Exception e)
        {
            Out.Log($"request failed: {e.GetType().Name}");
            Out.Fail(id, "helper_unavailable", "The helper could not do that.");
        }
    }

    Dictionary<string, object?> Windows()
    {
        var front = Apps.Frontmost();
        var pointer = Displays.Pointer();
        var wins = Apps.TopLevel();
        var top = wins.Select(w => w.Listed).ToList();
        var listed = WindowStack.AppWindows(top);
        // v1.10: each listed window's handle, as `window` takes it (AppWindows keeps the order it filters).
        var handles = wins.Where(w => WindowStack.IsAppWindow(w.Listed)).Select(w => w.Hwnd.ToInt64()).ToList();
        // v1.7: every app with a window of its own, wherever it is (another virtual desktop, minimised).
        var running = WindowStack.RunningPids(front?.Pid, top, ownerPids).Select(Apps.Info).ToList();
        return new()
        {
            ["frontmost"] = front is null ? null : new Dictionary<string, object?>
            {
                ["app"] = front.Name, ["bundle"] = front.Bundle, ["pid"] = front.Pid, ["own"] = ownerPids.Contains(front.Pid),
            },
            ["pointer"] = pointer is { } q ? new Dictionary<string, object?> { ["x"] = q.X, ["y"] = q.Y } : null,
            ["running"] = running.Select(a => new Dictionary<string, object?>
            {
                ["app"] = a.Name, ["bundle"] = a.Bundle, ["pid"] = a.Pid, ["hidden"] = false,
            }).ToList(),
            ["windows"] = listed.Select((w, i) => new Dictionary<string, object?>
            {
                ["id"] = i < handles.Count ? handles[i] : null, ["pid"] = w.Pid, ["app"] = w.App, ["title"] = w.Title, ["own"] = ownerPids.Contains(w.Pid),
                ["x"] = w.X, ["y"] = w.Y, ["width"] = w.Width, ["height"] = w.Height,
            }).ToList(),
        };
    }

    // ---- observe -----------------------------------------------------------------

    void Observe(object id, JsonObject p)
    {
        // An observe that answers takes the pending stop and reports it; with keep_stop
        // (the voice loop's reads) it reports it and leaves it pending.
        var keep = Json.Bool(p["keep_stop"]) == true;
        void Respond(Dictionary<string, object?> result)
        {
            lock (stateLock) result["stopped"] = (keep ? stop.Pending : stop.Take())?.Raw();
            Out.Respond(id, result);
        }
        if (Json.Bool(p["frame"]) == false)
        {
            if (Json.Bool(p["window"]) == true)
            {
                Out.Fail(id, "bad_request", "frame: false with window: true is refused.");
                return;
            }
            ObserveElementsOnly(p, Respond);
            return;
        }
        if (Json.Bool(p["window"]) == true)
        {
            ObserveWindow(id, p, Respond);
            return;
        }
        var display = (Json.Int(p["display"]) is { } d && d > 0 ? Displays.ById((uint)d) : null) ?? Displays.UnderPointer();
        var maxEdge = Math.Min(1920, Math.Max(320, Json.Int(p["max_edge"]) ?? 1280));
        var afterSeq = Json.Int(p["after_seq"]);
        var timeout = Math.Min(10_000, Math.Max(0, Json.Int(p["timeout_ms"]) ?? 1500)) / 1000.0;
        var wantElements = Json.Bool(p["elements"]) ?? true;
        var front = Apps.Frontmost();
        var result = Empty(front);
        var (frame, changed, hold) = capturer.Shoot(display, maxEdge, afterSeq, timeout, () => Verdict(display.Geometry, null));
        if (hold is not null || frame is null)
        {
            result["frames_held"] = Contract.Held(hold ?? "ax_read_failed", Json.EpochNow());
            Respond(result);
            return;
        }
        var mapping = new Mapping(frame.Width, frame.Height, frame.Display);
        result["frame"] = Contract.Frame(frame.Seq, frame.Capture, frame.CapturedAt, frame.Width, frame.Height, frame.Display,
            changed, frame.ChangedRect, Convert.ToBase64String(frame.Jpeg));
        result["pointer"] = PointerOn(mapping);
        if (wantElements)
        {
            var target = TargetApp(p) ?? front;
            if (target is not null) result["elements"] = ElementsOf(target, mapping, frame.Seq);
        }
        Respond(result);
    }

    static Dictionary<string, object?> Empty(AppInfo? front) => Contract.Observe(front?.Json());

    static AppInfo? TargetApp(JsonObject p) => Json.Str(p["target_app"]) is { } name ? Apps.Find(name) : null;

    static Dictionary<string, object?>? PointerOn(Mapping mapping) =>
        Displays.Pointer() is { } pt && mapping.ToShot(pt.X, pt.Y) is { } s ? Contract.Point(s.X, s.Y) : null;

    static Dictionary<string, object?> FrameJson(int seq, int capture, int width, int height, DisplayGeometry g, byte[]? jpeg) =>
        Contract.Frame(seq, capture, Json.EpochNow(), width, height, g, true, null, jpeg is null ? null : Convert.ToBase64String(jpeg));

    /// <summary>One app's element table against `mapping`, kept for act as "t&lt;seq&gt;". Null for our own app.</summary>
    Dictionary<string, object?>? ElementsOf(AppInfo app, Mapping mapping, int seq, double deadline = 0.8, bool withText = false)
    {
        if (ownerPids.Contains(app.Pid)) return null;
        var (entries, truncated, text, otherWindows) = ElementReader.Table(app.Pid, mapping, deadline: deadline, withText: withText);
        var tableId = $"t{seq}";
        lock (stateLock) tables.Add(tableId, app.Pid, entries);
        var output = Contract.Elements(tableId, truncated, app.Name, app.Bundle, app.Pid, entries.Select(e => e.Item), text, otherWindows);
        // UIPI: an app running as administrator shows little or nothing to a helper that isn't.
        if (Apps.BlockedByElevation(app.Pid)) output["blocked"] = "elevated";
        return output;
    }

    const double ElementsOnlyDeadline = 2.0;

    /// <summary>`frame: false`: the element table alone, in a frame of the display's own pixels (no picture).</summary>
    void ObserveElementsOnly(JsonObject p, Action<Dictionary<string, object?>> respond)
    {
        var front = Json.Bool(p["skip_own"]) == true ? Apps.FrontmostOther(ownerPids) : Apps.Frontmost();
        var target = TargetApp(p) ?? front;
        var result = Empty(front);
        var win = target is null ? null : Apps.FrontWindow(target.Pid);
        var g = Displays.For(win is null ? null : (win.Listed.X, win.Listed.Y, win.Listed.Width, win.Listed.Height)).Geometry;
        var (seq, capture) = capturer.NextVirtualSeq();
        int width = Math.Max(1, (int)Math.Round(g.WidthPt)), height = Math.Max(1, (int)Math.Round(g.HeightPt));
        var mapping = new Mapping(width, height, g);
        result["frame"] = FrameJson(seq, capture, width, height, g, null);
        result["pointer"] = PointerOn(mapping);
        if ((Json.Bool(p["elements"]) ?? true) && target is not null)
            result["elements"] = ElementsOf(target, mapping, seq, ElementsOnlyDeadline, Json.Bool(p["text"]) == true);
        respond(result);
    }

    /// <summary>`window: true`: the target app's frontmost window alone, long edge at most 768.</summary>
    void ObserveWindow(object id, JsonObject p, Action<Dictionary<string, object?>> respond)
    {
        var front = Json.Bool(p["skip_own"]) == true ? Apps.FrontmostOther(ownerPids) : Apps.Frontmost();
        var app = TargetApp(p) ?? front;
        if (app is null || ownerPids.Contains(app.Pid) || Apps.FrontWindow(app.Pid) is not { } win)
        {
            Out.Fail(id, "element_missing", "That app has no window on screen.");
            return;
        }
        const int windowEdge = 768;
        var edge = Math.Min(windowEdge, Math.Max(320, Json.Int(p["max_edge"]) ?? windowEdge));
        var l = win.Listed;
        var display = Displays.For((l.X, l.Y, l.Width, l.Height)).Geometry;
        var g = new DisplayGeometry(display.Id, l.X, l.Y, l.Width, l.Height, display.Scale);
        var result = Empty(front);
        var verdict = Verdict(g, win.Hwnd);
        if (verdict is MaskDecision.Hold hold)
        {
            result["frames_held"] = Contract.Held(hold.Reason, Json.EpochNow());
            respond(result);
            return;
        }
        var fields = ((MaskDecision.Mask)verdict).Rects;
        var (w, h) = Mapping.FrameSize(l.Width, l.Height, 1, edge);
        byte[] jpeg;
        try
        {
            var bounds = new RECT { Left = (int)l.X, Top = (int)l.Y, Right = (int)(l.X + l.Width), Bottom = (int)(l.Y + l.Height) };
            var own = Capturer.Window(win.Hwnd, bounds);
            if (own is null)
            {
                // The window can't print itself: the screen's pixels show whatever covers it, so every
                // window over the rect is checked, as for a screen frame, before it is grabbed.
                var cover = Verdict(g, null);
                if (cover is MaskDecision.Hold covered)
                {
                    result["frames_held"] = Contract.Held(covered.Reason, Json.EpochNow());
                    respond(result);
                    return;
                }
                fields = ((MaskDecision.Mask)cover).Rects;
                own = Capturer.Screen(bounds.Left, bounds.Top, bounds.Width, bounds.Height);
            }
            using var bmp = Capturer.Scale(own, w, h);
            Capturer.Mask(bmp, new Mapping(w, h, g), fields);
            jpeg = Capturer.Encode(bmp);
        }
        catch (Exception e)
        {
            Out.Fail(id, "helper_unavailable", $"The window could not be captured: {e.GetType().Name}");
            return;
        }
        var (seq, capture) = capturer.NextVirtualSeq();
        result["frame"] = FrameJson(seq, capture, w, h, g, jpeg);
        if (Json.Bool(p["elements"]) ?? true) result["elements"] = ElementsOf(app, new Mapping(w, h, g), seq);
        respond(result);
    }

    /// <summary>
    /// Whether a frame of `area` may go out: the focused element read first (a focused password
    /// field is blacked out, or holds the frame when it has no bounds), then every window shown
    /// in it scanned for password fields (UIA IsPassword) within a total time budget. A scan that
    /// fails or runs out holds the frame when its window is in front or holds the focused password
    /// field; a background window's counts as showing none. A budget spent before every window was
    /// scanned holds the frame. A window of an app running as administrator can't be read: in
    /// front it holds the frame as "elevated". Cowork's own windows are always blacked out (the
    /// Mac leaves them out of the capture), whatever the budget. With `only`, that window alone.
    /// </summary>
    MaskDecision Verdict(DisplayGeometry area, IntPtr? only)
    {
        var fg = GetAncestor(GetForegroundWindow(), GA_ROOT);
        var windows = Apps.TopLevel().Where(w => !w.Listed.Cloaked && !w.Listed.Minimized && !w.Listed.Transparent
            && w.Listed.X < area.X + area.WidthPt && area.X < w.Listed.X + w.Listed.Width
            && w.Listed.Y < area.Y + area.HeightPt && area.Y < w.Listed.Y + w.Listed.Height
            && (only is null || w.Hwnd == only)).ToList();
        var focus = FocusedField(windows.Select(w => w.Listed.Pid).ToHashSet());
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var spent = false;
        var scans = new List<WindowScan>();
        // Cowork's own windows first: blacked out whatever happens to the budget after.
        foreach (var w in windows.Where(w => ownerPids.Contains(w.Listed.Pid)))
        {
            var l = w.Listed;
            scans.Add(new WindowScan(l.Pid, new MaskScan.Complete([[l.X, l.Y, l.Width, l.Height]]), false));
        }
        foreach (var w in windows.Where(w => !ownerPids.Contains(w.Listed.Pid)))
        {
            var frontmost = only is not null || w.Hwnd == fg;
            var l = w.Listed;
            if (Apps.BlockedByElevation(l.Pid))
            {
                scans.Add(new WindowScan(l.Pid, new MaskScan.Elevated(), frontmost));
                continue;
            }
            var left = VerdictBudgetMs - (int)clock.ElapsedMilliseconds;
            if (left <= 0)
            {
                spent = true;
                break;
            }
            var task = Task.Run(() => Uia.FromHandle(w.Hwnd) is { } root ? Uia.PasswordRects(root.El) : null);
            MaskScan scan = !task.Wait(TimeSpan.FromMilliseconds(Math.Min(frontmost ? 1000 : 400, left))) ? new MaskScan.Incomplete()
                : task.Result is { } rects ? new MaskScan.Complete(rects) : new MaskScan.Failed();
            scans.Add(new WindowScan(l.Pid, scan, frontmost));
        }
        return FrameCheck.Decide(focus, scans, spent);
    }

    /// <summary>All window scans of one frame check together, at most this long.</summary>
    const int VerdictBudgetMs = 3000;

    /// <summary>The focused element when it is a password field of an app shown in the area.</summary>
    static FocusRead FocusedField(IReadOnlySet<int> shownPids)
    {
        var task = Task.Run(() =>
        {
            try { return Uia.Read(Uia.A.GetFocusedElementBuildCache(Uia.Cache)); } catch (Exception) { return null; }
        });
        // Unread in time or unreadable: the window scans decide, as on the Mac.
        if (!task.Wait(TimeSpan.FromMilliseconds(300)) || task.Result is not { } node || !node.Password) return new FocusRead.Plain();
        if (!shownPids.Contains(node.Pid)) return new FocusRead.Plain();
        return new FocusRead.Secure(node.Pid, node.Rect);
    }

    // ---- act ---------------------------------------------------------------------

    public void DrainAndRelease() => actQueue.Sync(executor.ReleaseAll);

    void Act(object id, JsonObject p)
    {
        var commands = p["commands"] as JsonArray ?? [];
        var forbidden = (p["forbidden_rects"] as JsonArray ?? [])
            .Select(r => r is JsonArray a && a.Count == 4 && a.All(v => Json.Number(v) is not null) ? a.Select(v => Json.Number(v)!.Value).ToArray() : null)
            .Where(r => r is not null).Select(r => r!).ToList();
        // Without the stop controls, Esc twice and taking over could not stop the agent: it does not act.
        if (!watch.Running)
        {
            var results = commands.Select((_, i) => i == 0
                ? new Dictionary<string, object?> { ["i"] = i, ["ok"] = false, ["error"] = "permission_missing", ["message"] = "Stop controls aren't ready yet, so Esc twice couldn't stop it." }
                : new Dictionary<string, object?> { ["i"] = i, ["ok"] = false, ["error"] = "skipped" }).ToList();
            Out.Respond(id, new() { ["results"] = results, ["stopped"] = null, ["last_seq"] = capturer.LatestSeq });
            return;
        }
        lock (stateLock)
        {
            acting = true;
            confirmGrace.ActStarted();
        }
        var (res, stopped) = executor.Run(commands, Json.Str(p["table_id"]), forbidden);
        // Events still in flight count as ours for a moment.
        Thread.Sleep(150);
        lock (stateLock) acting = false;
        Out.Respond(id, new() { ["results"] = res, ["stopped"] = stopped, ["last_seq"] = capturer.LatestSeq });
    }
}

static class Program
{
    [MTAThread]
    static int Main(string[] args)
    {
        var owners = new HashSet<int>();
        string? shortcut = null;
        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--owner-pid" when i + 1 < args.Length:
                    if (int.TryParse(args[++i], out var pid)) owners.Add(pid);
                    break;
                case "--shortcut" when i + 1 < args.Length:
                    shortcut = args[++i];
                    break;
                case "--version":
                    Console.WriteLine($"CoworkComputerHelper protocol {Helper.ProtocolVersion}");
                    return 0;
                case "--probe":
                    // Settings' re-check before the feature runs, as the Swift helper's: one JSON line, then
                    // exit, nothing started. Windows asks for neither permission, and the stop controls poll
                    // input (GetLastInputInfo), which needs no grant either.
                    Console.WriteLine("{\"screen\":true,\"accessibility\":true,\"stop_controls\":true}");
                    return 0;
            }
        }
        if (!OperatingSystem.IsWindows())
        {
            Console.Error.WriteLine("[computer-helper] Windows only");
            return 2;
        }
        if (owners.Count == 0 && ParentPid() is { } parent) owners.Add(parent);
        var helper = new Helper(owners);
        helper.Start(shortcut);
        Out.Event("ready", helper.Status());
        using var stdin = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false));
        var lines = new BoundedLines(stdin);
        while (lines.Next() is { } next)
        {
            switch (next)
            {
                case BoundedLines.Whole { Text.Length: > 0 } whole:
                    helper.Handle(whole.Text);
                    break;
                case BoundedLines.TooLong tooLong:
                    // Skipped whole; answered when its id can be read, so main's request doesn't wait out its timeout.
                    Out.Log("skipped a request line over the size cap");
                    if (BoundedLines.IdIn(tooLong.Head) is { } id) Out.Fail(id, "bad_command", "That request is too long.");
                    break;
            }
        }
        // stdin closed: Electron main is gone or stopped us. A running batch is stopped, then
        // held keys are let go on the act queue, after it, so the two never post at once.
        helper.SetStop(StopState.StopRequest, announce: false);
        helper.DrainAndRelease();
        return 0;
    }
}
