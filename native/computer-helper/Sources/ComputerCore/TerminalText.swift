import Foundation

/// A terminal's output (contract v1.7): a terminal draws what it prints into
/// one text area, whose value is the whole buffer. Every other field's value
/// stays unread, but a terminal's is what "look at the terminal" is about, so
/// for a terminal app alone the read carries its last lines, as `text` lines
/// with the path "terminal", and the table lists it as one read-only element
/// with the role "terminal". Secrets in it are masked by the desktop before
/// anything leaves it (src/shared/secret-scrub.ts).
public enum TerminalText {
    /// The table's role for it: read only, never pressed or typed into.
    public static let role = "terminal"
    /// The path of its lines in `text`.
    public static let path = "terminal"
    /// Its name in the table.
    public static let name = "Terminal output"
    /// Why an act on it is refused.
    public static let readOnly = "The terminal's output can only be read."
    /// The most lines kept: the last ones.
    public static let maxLines = 80
    /// The most characters kept, so the rest of the window's text still fits a read.
    public static let maxChars = 4_000
    /// How much of the buffer's end is read to find them.
    public static let readChars = 24_000

    /// The terminal apps, by bundle id.
    public static let bundles: Set<String> = [
        "com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "net.kovidgoyal.kitty",
        "com.github.wez.wezterm", "org.alacritty", "io.alacritty", "com.mitchellh.ghostty",
    ]

    public static func isTerminal(bundle: String) -> Bool { bundles.contains(bundle) }

    /// The last lines of `buffer` that fit: blank lines at its end dropped, each
    /// line's trailing spaces too, at most `maxLines` lines and `maxChars`
    /// characters (a line longer than ReadText's cap is cut there). `cut` is
    /// true when the buffer holds more before them. `bufferCut`: what was read
    /// is the end of a longer buffer.
    public static func tail(_ buffer: String, bufferCut: Bool = false,
                            maxLines: Int = maxLines, maxChars: Int = maxChars) -> (lines: [String], cut: Bool) {
        var all = buffer.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map { line -> String in
                var s = String(line)
                while let last = s.last, last.isWhitespace { s.removeLast() }
                return s
            }
        // A partial first line, when the read began inside one.
        if bufferCut, !all.isEmpty { all.removeFirst() }
        while let last = all.last, last.isEmpty { all.removeLast() }
        var kept: [String] = []
        var chars = 0
        var index = all.count - 1
        while index >= 0, kept.count < maxLines {
            let raw = all[index]
            let line = raw.count > ReadText.maxLineChars ? String(raw.prefix(ReadText.maxLineChars - 1)) + "…" : raw
            if chars + line.count > maxChars { break }
            kept.append(line)
            chars += line.count
            index -= 1
        }
        return (kept.reversed(), index >= 0 || bufferCut)
    }

    /// The table item's value: its last line that says something.
    public static func lastLine(_ lines: [String]) -> String? {
        lines.last { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    }

    /// Where a terminal's output area shows on the frame, and how much of it
    /// does: its visible part. Scrolled back, the text area is the whole
    /// buffer, its top far above the screen (owner retest: Terminal's at
    /// y -1867), so its corner is never on the frame; only what shows counts.
    public static func shown(x: Double, y: Double, w: Double, h: Double, on mapping: Mapping) -> (rect: (x: Int, y: Int, w: Int, h: Int), area: Double)? {
        guard w > 1, h > 1, let r = mapping.rectToShot(x: x, y: y, w: w, h: h) else { return nil }
        return (r, Double(r.w * r.h))
    }
}

extension ReadText {
    /// The read with a terminal's lines first, then the rest of the window's
    /// text (`other`) as far as it fits; cut when either was.
    public static func withTerminal(_ lines: [String], cut terminalCut: Bool, then other: ReadText?) -> ReadText {
        var out = ReadText()
        for line in lines { out.add(line, path: TerminalText.path) }
        for line in other?.lines ?? [] { out.add(line.text, path: line.path) }
        // Marked last: a cut read takes no more lines.
        if terminalCut || other?.cut == true { out.markCut() }
        return out
    }
}
