// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
namespace Cowork.ComputerCore;

/// <summary>Cheap change detection for screen frames: a 256 x 160 luma grid per frame.</summary>
public sealed class FrameGate(int threshold = 6)
{
    public const int Cols = 256, Rows = 160;
    public int Threshold { get; } = threshold;
    public byte[]? Last { get; private set; }

    /// <summary>Samples a luma grid from 32-bit BGRA pixels.</summary>
    public static byte[] Grid(ReadOnlySpan<byte> bytes, int width, int height, int stride)
    {
        var output = new byte[Cols * Rows];
        var xs = new int[Cols];
        for (var c = 0; c < Cols; c++) xs[c] = Math.Min(width - 1, (c * width + width / 2) / Cols) * 4;
        for (var r = 0; r < Rows; r++)
        {
            var row = Math.Min(height - 1, (r * height + height / 2) / Rows) * stride;
            for (var c = 0; c < Cols; c++)
            {
                var o = row + xs[c];
                output[r * Cols + c] = (byte)((bytes[o] * 29 + bytes[o + 1] * 150 + bytes[o + 2] * 77) >> 8);
            }
        }
        return output;
    }

    /// <summary>Feeds a grid; null when unchanged, else the changed rect [x, y, w, h].</summary>
    public int[]? Feed(byte[] grid, int width, int height)
    {
        if (Last is not { } prev || prev.Length != grid.Length)
        {
            Last = grid;
            return [0, 0, width, height];
        }
        int minC = int.MaxValue, minR = int.MaxValue, maxC = -1, maxR = -1;
        for (var i = 0; i < grid.Length; i++)
        {
            if (Math.Abs(grid[i] - prev[i]) <= Threshold) continue;
            int r = i / Cols, c = i % Cols;
            minC = Math.Min(minC, c); maxC = Math.Max(maxC, c); minR = Math.Min(minR, r); maxR = Math.Max(maxR, r);
        }
        if (maxC < 0) return null;
        Last = grid;
        double cw = (double)width / Cols, rh = (double)height / Rows;
        int x = (int)(minC * cw), y = (int)(minR * rh);
        return [x, y, (int)((maxC + 1) * cw) - x, (int)((maxR + 1) * rh) - y];
    }

    public void Reset() => Last = null;
}
