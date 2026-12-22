import Foundation

/// What a read task reads (contract v1.5, observe `text: true`): the static
/// text of the app's windows in reading order, each line with the named
/// containers above it, for "read my latest messages" and "what's new".
/// Never a field's value: what someone is typing isn't read out. Capped so a
/// long page stays one request.
public struct ReadText: Sendable {
    public static let maxLines = 250
    public static let maxChars = 6_000
    public static let maxLineChars = 300
    /// How many pieces a read that keeps its end looks at before it stops walking.
    public static let maxSeen = 2_000

    /// Which end a read keeps when there is more than fits: the start (reading order, a terminal first), or the
    /// end (ENG-5836: a window's text, where the sidebar comes first in reading order and a chat's newest
    /// message last; the owner's Slack stats table was what got cut).
    public enum Keep: Sendable { case start, end }
    public let keep: Keep
    private var seenPieces = 0

    public struct Line: Equatable, Sendable {
        public var text: String
        public var path: String
    }

    public private(set) var lines: [Line] = []
    public private(set) var chars = 0
    /// Some text didn't fit.
    public private(set) var cut = false

    public init(keep: Keep = .start) { self.keep = keep }

    /// Adds one piece of text: whitespace collapsed, empty or a repeat of
    /// the line before skipped, at most `maxLineChars`. False once full.
    @discardableResult
    public mutating func add(_ raw: String, path: String) -> Bool {
        guard keep == .start ? !cut : seenPieces < Self.maxSeen else { return false }
        let text = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !text.isEmpty, text != lines.last?.text else { return true }
        let line = text.count > Self.maxLineChars ? String(text.prefix(Self.maxLineChars - 1)) + "…" : text
        if keep == .end {
            seenPieces += 1
            lines.append(Line(text: line, path: path))
            chars += line.count
            // Over: the oldest lines go, and the read is cut.
            while lines.count > Self.maxLines || chars > Self.maxChars {
                chars -= lines.removeFirst().text.count
                cut = true
            }
            if seenPieces >= Self.maxSeen { cut = true }
            return seenPieces < Self.maxSeen
        }
        guard lines.count < Self.maxLines, chars + line.count <= Self.maxChars else {
            cut = true
            return false
        }
        lines.append(Line(text: line, path: path))
        chars += line.count
        return true
    }

    /// More was there than this read keeps.
    public mutating func markCut() { cut = true }

    public var json: [String: Any] {
        ["lines": lines.map { ["text": $0.text, "path": $0.path] }, "cut": cut]
    }
}

/// A browser's tab strip in the element table: a window with hundreds of
/// tabs would fill it and push the page out. The table keeps the selected
/// tab and the ones nearest it; the browsers that can be scripted list every
/// tab another way (main's browser tabs).
public enum TabStrip {
    public static let maxTabs = 10

    /// Which of a strip's `count` tabs to keep: at most `most`, the selected
    /// one (when known) as near the middle as the ends allow, in order.
    public static func kept(count: Int, selected: Int?, most: Int = maxTabs) -> Range<Int> {
        guard count > most else { return 0..<max(0, count) }
        let centre = selected.map { min(max(0, $0), count - 1) } ?? 0
        let start = min(max(0, centre - most / 2), count - most)
        return start..<(start + most)
    }
}

/// Which apps' web content shows to Accessibility only when asked, and how.
public enum WebContent {
    /// Chromium browsers: they build their page's tree on AXEnhancedUserInterface.
    public static let chromiumBrowsers: Set<String> = [
        "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary",
        "com.google.chrome.for.testing", "org.chromium.Chromium",
        "com.microsoft.edgemac", "com.microsoft.edgemac.Beta", "com.microsoft.edgemac.Dev", "com.microsoft.edgemac.Canary",
        "com.brave.Browser", "com.brave.Browser.beta", "com.brave.Browser.nightly",
        "company.thebrowser.Browser", "com.vivaldi.Vivaldi", "com.operasoftware.Opera",
    ]

    /// The attribute that turns an app's web content on: AXEnhancedUserInterface
    /// for a Chromium browser, AXManualAccessibility (Electron's) for any other.
    public static func attribute(bundle: String) -> String {
        chromiumBrowsers.contains(bundle) ? "AXEnhancedUserInterface" : "AXManualAccessibility"
    }

    /// How long a first read waits for the page's tree after turning it on:
    /// Electron builds it at once; Chrome took 1.5 to 3 s on a real page.
    public static func settle(bundle: String) -> Double {
        chromiumBrowsers.contains(bundle) ? 3.0 : 0.3
    }
}
