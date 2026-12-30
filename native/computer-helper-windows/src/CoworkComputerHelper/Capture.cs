// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using Cowork.ComputerCore;
using static CoworkComputerHelper.Native;

namespace CoworkComputerHelper;

/// <summary>One encoded, masked frame.</summary>
sealed record Frame(int Seq, int Capture, double CapturedAt, int Width, int Height, DisplayGeometry Display, int[]? ChangedRect, byte[] Jpeg);

/// <summary>
/// Screen frames on demand (no stream runs between observes): GDI BitBlt of a
/// monitor, PrintWindow for one window, scaled to the frame size, password
/// fields blacked out, JPEG-encoded. A frame may go out only when every scan
/// of the windows shown in it finished (MaskDecision); otherwise it is held.
/// `seq` counts every frame and table the helper answers; `capture` changes
/// when the display or the frame size does, so main drops older geometry.
/// </summary>
sealed class Capturer
{
    const long JpegQuality = 70;
    readonly object gate = new();
    int seq;
    int generation;
    (uint Display, int W, int H)? runKey;
    readonly FrameGate frameGate = new();

    public int LatestSeq { get { lock (gate) return seq; } }

    public (int Seq, int Capture) NextVirtualSeq()
    {
        lock (gate) { seq++; return (seq, generation); }
    }

    static readonly ImageCodecInfo? JpegCodec = ImageCodecInfo.GetImageEncoders().FirstOrDefault(c => c.FormatID == ImageFormat.Jpeg.Guid);

    public static byte[] Encode(Bitmap bmp)
    {
        using var ms = new MemoryStream();
        if (JpegCodec is null) { bmp.Save(ms, ImageFormat.Jpeg); return ms.ToArray(); }
        using var p = new EncoderParameters(1);
        p.Param[0] = new EncoderParameter(Encoder.Quality, JpegQuality);
        bmp.Save(ms, JpegCodec, p);
        return ms.ToArray();
    }

    /// <summary>The screen's pixels in a rect of the virtual desktop.</summary>
    public static Bitmap Screen(int x, int y, int w, int h)
    {
        var bmp = new Bitmap(Math.Max(1, w), Math.Max(1, h), PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(bmp);
        var dst = g.GetHdc();
        var src = GetDC(IntPtr.Zero);
        try { BitBlt(dst, 0, 0, w, h, src, x, y, SRCCOPY | CAPTUREBLT); }
        finally
        {
            ReleaseDC(IntPtr.Zero, src);
            g.ReleaseHdc(dst);
        }
        return bmp;
    }

    /// <summary>One window's own pixels (PrintWindow), even where another window covers it; null when
    /// the window can't print itself or prints blank. The caller then grabs the screen, which shows
    /// whatever covers the window, so it checks every window over the rect first.</summary>
    public static Bitmap? Window(IntPtr hwnd, RECT bounds)
    {
        GetWindowRect(hwnd, out var full);
        var bmp = new Bitmap(Math.Max(1, full.Width), Math.Max(1, full.Height), PixelFormat.Format32bppArgb);
        bool ok;
        using (var g = Graphics.FromImage(bmp))
        {
            var hdc = g.GetHdc();
            try { ok = PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT); }
            finally { g.ReleaseHdc(hdc); }
        }
        if (!ok || Blank(bmp))
        {
            bmp.Dispose();
            return null;
        }
        // The visible bounds sit inside the full rect (invisible resize borders).
        var crop = new Rectangle(bounds.Left - full.Left, bounds.Top - full.Top, bounds.Width, bounds.Height);
        crop.Intersect(new Rectangle(0, 0, bmp.Width, bmp.Height));
        if (crop.Width <= 0 || crop.Height <= 0) return bmp;
        var cut = bmp.Clone(crop, PixelFormat.Format32bppArgb);
        bmp.Dispose();
        return cut;
    }

    static bool Blank(Bitmap bmp)
    {
        var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            var stride = data.Stride;
            for (var y = 0; y < bmp.Height; y += Math.Max(1, bmp.Height / 16))
                for (var x = 0; x < bmp.Width; x += Math.Max(1, bmp.Width / 16))
                {
                    var px = Marshal.ReadInt32(data.Scan0, y * stride + x * 4);
                    if ((px & 0x00FFFFFF) != 0) return false;
                }
            return true;
        }
        finally { bmp.UnlockBits(data); }
    }

    public static Bitmap Scale(Bitmap src, int w, int h)
    {
        if (src.Width == w && src.Height == h) return src;
        var dst = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(dst);
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.DrawImage(src, new Rectangle(0, 0, w, h));
        src.Dispose();
        return dst;
    }

    /// <summary>Blacks out each password field (global x, y, w, h) on the frame.</summary>
    public static void Mask(Bitmap bmp, Mapping mapping, IEnumerable<double[]> fields)
    {
        using var g = Graphics.FromImage(bmp);
        foreach (var f in fields)
        {
            if (f.Length != 4 || mapping.RectToShot(f[0] - 2, f[1] - 2, f[2] + 4, f[3] + 4) is not { } r) continue;
            g.FillRectangle(Brushes.Black, r.X, r.Y, r.W, r.H);
        }
    }

    public static byte[] Grid(Bitmap bmp)
    {
        var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            unsafe
            {
                var span = new ReadOnlySpan<byte>((void*)data.Scan0, data.Stride * bmp.Height);
                return FrameGate.Grid(span, bmp.Width, bmp.Height, data.Stride);
            }
        }
        finally { bmp.UnlockBits(data); }
    }

    /// <summary>
    /// A frame of `display`, long edge at most `maxEdge`. With `afterSeq`, it waits up to
    /// `timeout` seconds for the screen to change, then answers the newest with changed false.
    /// Null with a hold reason when the frame may not go out.
    /// </summary>
    public (Frame? Frame, bool Changed, string? Hold) Shoot(Displays.Monitor display, int maxEdge, int? afterSeq, double timeout, Func<MaskDecision> verdict)
    {
        var g = display.Geometry;
        var (w, h) = Mapping.FrameSize(g.WidthPt, g.HeightPt, 1, maxEdge);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        lock (gate)
        {
            var key = (g.Id, w, h);
            if (runKey != key)
            {
                runKey = key;
                generation++;
                frameGate.Reset();
            }
        }
        while (true)
        {
            var decision = verdict();
            if (decision is MaskDecision.Hold hold) return (null, false, hold.Reason);
            var fields = ((MaskDecision.Mask)decision).Rects;
            var bmp = Scale(Screen((int)g.X, (int)g.Y, (int)g.WidthPt, (int)g.HeightPt), w, h);
            try
            {
                var mapping = new Mapping(w, h, g);
                Mask(bmp, mapping, fields);
                var grid = Grid(bmp);
                int[]? changedRect;
                lock (gate) changedRect = frameGate.Feed(grid, w, h);
                var changed = changedRect is not null;
                var waiting = afterSeq is not null && !changed && clock.Elapsed.TotalSeconds < timeout;
                if (waiting)
                {
                    Thread.Sleep(100);
                    continue;
                }
                int s, run;
                lock (gate) { seq++; s = seq; run = generation; }
                return (new Frame(s, run, Json.EpochNow(), w, h, g, changedRect, Encode(bmp)), changed || afterSeq is null, null);
            }
            finally { bmp.Dispose(); }
        }
    }
}
