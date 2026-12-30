using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>
/// Stop controls and hold-to-talk without any input hook (low-level hooks are
/// what antivirus tools flag). One thread polls every 20 ms (InputPoll: the
/// last-input tick, the pointer, the buttons, Esc, the modifiers) and feeds the
/// arbiter: Esc twice stops, and while busy the person's own input takes over.
/// Another thread owns the talk hotkey (RegisterHotKey) and polls its keys
/// while held, to report talk_up. When another app holds the combination, the
/// polling thread watches the keys instead (talk "tap").
/// </summary>
sealed class InputWatch
{
    public Func<bool> Busy { get; set; } = () => false;
    /// <summary>A voice call is live or voice work is pending (main's set_busy `armed`): Esc twice stops it all.</summary>
    public Func<bool> Armed { get; set; } = () => false;
    public Action<InputArbiter.Decision>? OnDecision { get; set; }
    public Action? OnEscapeKey { get; set; }
    public Action<TalkTracker.Edge, string>? OnTalk { get; set; }
    public Func<double> LastInjected { get; set; } = () => 0;

    readonly InputArbiter arbiter = new();
    readonly InputPoll poll = new();
    volatile bool running;
    public bool Running => running;

    // The talk key.
    readonly TalkTracker tracker = new();
    readonly object talkGate = new();
    Shortcut? shortcut;
    volatile string talkVia = "none";
    public string TalkVia => talkVia;
    uint hotkeyThread;
    TaskCompletionSource<bool>? applying;
    const int HotkeyId = 0x434F;
    const uint ApplyMessage = WM_APP + 1;

    static bool Down(int vk) => (GetAsyncKeyState(vk) & 0x8000) != 0;

    public void Start()
    {
        var p = new Thread(PollLoop) { IsBackground = true, Name = "cowork-input-poll" };
        p.Start();
        var h = new Thread(HotkeyLoop) { IsBackground = true, Name = "cowork-hotkey" };
        var ready = new ManualResetEventSlim();
        h.Start(ready);
        ready.Wait(TimeSpan.FromSeconds(2));
    }

    void PollLoop()
    {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        running = true;
        while (true)
        {
            try { Tick(); } catch (Exception e) { Out.Log($"input poll: {e.GetType().Name}"); }
            Thread.Sleep(20);
        }
    }

    void Tick()
    {
        var info = new LASTINPUTINFO { cbSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf<LASTINPUTINFO>() };
        GetLastInputInfo(ref info);
        GetCursorPos(out var pt);
        ulong mods = 0;
        if (Down(0x11)) mods |= Keys.ModifierFlags["ctrl"];
        if (Down(0x10)) mods |= Keys.ModifierFlags["shift"];
        if (Down(0x12)) mods |= Keys.ModifierFlags["alt"];
        if (Down(0x5B) || Down(0x5C)) mods |= Keys.ModifierFlags["win"];
        var talkHeld = tracker.Held;
        // The tap route: the hotkey couldn't be registered, so the keys are watched here.
        if (talkVia == "tap" && shortcut is { } s)
        {
            var all = s.HeldVks.All(vk => Down(vk));
            lock (talkGate)
            {
                if (all && tracker.HotkeyPressed() is { } d) OnTalk?.Invoke(d, "tap");
                else if (tracker.Poll(all) is { } u) OnTalk?.Invoke(u, "tap");
            }
            talkHeld = tracker.Held || all;
        }
        var sample = new InputPoll.Sample(
            Json.EpochNow(), info.dwTime, pt.X, pt.Y, Down(0x01), Down(0x02), Down(0x04), Down(0x1B), mods, LastInjected(), talkHeld);
        foreach (var e in poll.Feed(sample))
        {
            if (e.Kind == ObservedInput.InputKind.KeyDown && e.KeyCode == Keys.EscapeVk) OnEscapeKey?.Invoke();
            var d = arbiter.Observe(e, Busy(), Armed());
            if (d != InputArbiter.Decision.Ignore) OnDecision?.Invoke(d);
        }
    }

    void HotkeyLoop(object? ready)
    {
        hotkeyThread = GetCurrentThreadId();
        // Makes this thread's message queue before anyone posts to it.
        PeekMessageW(out _, IntPtr.Zero, 0, 0, 0);
        ((ManualResetEventSlim)ready!).Set();
        while (true)
        {
            if (tracker.Held && talkVia == "hotkey")
            {
                // Held: poll for the release while still answering messages.
                while (PeekMessageW(out var m, IntPtr.Zero, 0, 0, 1)) Handle(m);
                if (shortcut is { } s)
                {
                    var all = s.HeldVks.All(vk => Down(vk));
                    lock (talkGate)
                        if (tracker.Poll(all) is { } up) OnTalk?.Invoke(up, "hotkey");
                }
                Thread.Sleep(20);
                continue;
            }
            if (GetMessageW(out var msg, IntPtr.Zero, 0, 0) <= 0) return;
            Handle(msg);
        }
    }

    void Handle(MSG msg)
    {
        if (msg.message == WM_HOTKEY && (int)msg.wParam.ToUInt32() == HotkeyId)
        {
            lock (talkGate)
                if (tracker.HotkeyPressed() is { } d) OnTalk?.Invoke(d, "hotkey");
        }
        else if (msg.message == ApplyMessage)
        {
            UnregisterHotKey(IntPtr.Zero, HotkeyId);
            var ok = shortcut is { } s && RegisterHotKey(IntPtr.Zero, HotkeyId, s.HotkeyModifiers, s.Vk);
            talkVia = ok ? "hotkey" : shortcut is not null ? "tap" : "none";
            applying?.TrySetResult(ok);
        }
    }

    /// <summary>Registers the hold-to-talk shortcut: the hotkey first, the key watch as the fallback.</summary>
    public Dictionary<string, object?> Apply(string combo)
    {
        if (Shortcut.Parse(combo) is not { } s) return new() { ["registered"] = false, ["via"] = "none", ["error"] = "bad_shortcut" };
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (talkGate)
        {
            shortcut = s;
            applying = done;
        }
        if (hotkeyThread == 0 || !PostThreadMessageW(hotkeyThread, ApplyMessage, UIntPtr.Zero, IntPtr.Zero))
        {
            talkVia = "tap";
            return new() { ["registered"] = true, ["via"] = "tap" };
        }
        done.Task.Wait(TimeSpan.FromSeconds(2));
        return new() { ["registered"] = talkVia != "none", ["via"] = talkVia };
    }
}
