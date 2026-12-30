// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
using System.Runtime.InteropServices;
using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>
/// Posts planned events with SendInput. Every event carries the COWK tag in
/// dwExtraInfo. Pointer events go to absolute positions on the virtual
/// desktop, in physical pixels. Character keys go through the person's layout
/// (VkKeyScanW); text goes as Unicode, independent of the layout.
/// </summary>
sealed class Poster
{
    static readonly IntPtr TagPtr = new(Tag.CoworkEventTag);
    static readonly int InputSize = Marshal.SizeOf<INPUT>();
    readonly object gate = new();

    /// <summary>When the last event went out (seconds since 1970).</summary>
    public double LastPosted { get; private set; }

    public sealed class PostFailed : Exception;

    void Send(params INPUT[] inputs)
    {
        lock (gate)
        {
            LastPosted = Json.EpochNow();
            var sent = SendInput((uint)inputs.Length, inputs, InputSize);
            LastPosted = Json.EpochNow();
            if (sent != inputs.Length) throw new PostFailed();
        }
    }

    static INPUT Mouse(uint flags, int dx = 0, int dy = 0, int data = 0) => new()
    {
        type = INPUT_MOUSE,
        u = new InputUnion { mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags, dwExtraInfo = TagPtr } },
    };

    static INPUT Key(ushort vk, ushort scan, uint flags) => new()
    {
        type = INPUT_KEYBOARD,
        u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags, dwExtraInfo = TagPtr } },
    };

    /// <summary>A virtual-desktop position as SendInput's 0..65535 absolute coordinates.</summary>
    static (int X, int Y) Absolute(double x, double y)
    {
        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = Math.Max(2, GetSystemMetrics(SM_CXVIRTUALSCREEN)), vh = Math.Max(2, GetSystemMetrics(SM_CYVIRTUALSCREEN));
        return ((int)Math.Round((x - vx) * 65535.0 / (vw - 1)), (int)Math.Round((y - vy) * 65535.0 / (vh - 1)));
    }

    static uint ButtonFlag(MouseButton b, bool down)
    {
        if (b != MouseButton.Middle && GetSystemMetrics(SM_SWAPBUTTON) != 0) b = b == MouseButton.Left ? MouseButton.Right : MouseButton.Left;
        return b switch
        {
            MouseButton.Left => down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP,
            MouseButton.Right => down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP,
            _ => down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP,
        };
    }

    /// <summary>The virtual key for a contract key name: a character through the layout, else the table.</summary>
    public static ushort VkFor(string key)
    {
        if (key.Length == 1 && !char.IsLetterOrDigit(key[0]))
        {
            var r = VkKeyScanW(key[0]);
            if (r != -1 && (r & 0xFF) != 0xFF) return (ushort)(r & 0xFF);
        }
        return Keys.Vk.TryGetValue(key, out var vk) ? vk : (ushort)0;
    }

    static INPUT KeyEvent(ushort vk, bool up)
    {
        var scan = (ushort)MapVirtualKeyW(vk, 0);
        uint flags = up ? KEYEVENTF_KEYUP : 0;
        if (Keys.IsExtended(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
        return Key(vk, scan, flags);
    }

    public void Post(OSEvent e)
    {
        const uint abs = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        switch (e.Kind)
        {
            case OSEvent.EventKind.MouseMove:
            case OSEvent.EventKind.MouseDrag:
            {
                var (x, y) = Absolute(e.X ?? 0, e.Y ?? 0);
                Send(Mouse(MOUSEEVENTF_MOVE | abs, x, y));
                break;
            }
            case OSEvent.EventKind.MouseDown:
            case OSEvent.EventKind.MouseUp:
            {
                var down = e.Kind == OSEvent.EventKind.MouseDown;
                if (e.X is { } ex && e.Y is { } ey)
                {
                    var (x, y) = Absolute(ex, ey);
                    Send(Mouse(MOUSEEVENTF_MOVE | abs | ButtonFlag(e.Button, down), x, y));
                }
                else Send(Mouse(ButtonFlag(e.Button, down)));
                break;
            }
            case OSEvent.EventKind.Scroll:
            {
                var (v, h) = EventPlanner.WheelData(e);
                if (v != 0) Send(Mouse(MOUSEEVENTF_WHEEL, data: v));
                if (h != 0) Send(Mouse(MOUSEEVENTF_HWHEEL, data: h));
                break;
            }
            case OSEvent.EventKind.KeyDown:
            case OSEvent.EventKind.KeyUp:
            {
                var vk = VkFor(Keys.OnWindows(e.Key ?? ""));
                if (vk == 0) break; // fn has no key here
                Send(KeyEvent(vk, e.Kind == OSEvent.EventKind.KeyUp));
                break;
            }
            case OSEvent.EventKind.Unicode:
                Send(Unicode(e.Text ?? ""));
                break;
        }
    }

    /// <summary>Text as Unicode key events; a line break is Return and a tab is Tab, as apps expect.</summary>
    static INPUT[] Unicode(string text)
    {
        var inputs = new List<INPUT>();
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n') continue;
            if (c is '\n' or '\r' or '\t')
            {
                var vk = (ushort)(c == '\t' ? 0x09 : 0x0D);
                inputs.Add(KeyEvent(vk, false));
                inputs.Add(KeyEvent(vk, true));
                continue;
            }
            inputs.Add(Key(0, c, KEYEVENTF_UNICODE));
            inputs.Add(Key(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        }
        return inputs.ToArray();
    }

    /// <summary>Runs `between` with a tagged Alt held: the system then lets this process set the foreground window.</summary>
    public void WithAltHeld(Action between)
    {
        try { Send(KeyEvent(0xA4, false)); } catch (PostFailed) { }
        try { between(); }
        finally { try { Send(KeyEvent(0xA4, true)); } catch (PostFailed) { } }
    }
}
