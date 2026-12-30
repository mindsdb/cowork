import Testing
@testable import ComputerCore

@Suite struct TerminalTextTests {
    @Test func knowsTheTerminalApps() {
        for bundle in ["com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "net.kovidgoyal.kitty",
                       "com.github.wez.wezterm", "org.alacritty", "com.mitchellh.ghostty"] {
            #expect(TerminalText.isTerminal(bundle: bundle))
        }
        #expect(!TerminalText.isTerminal(bundle: "com.google.Chrome"))
        #expect(!TerminalText.isTerminal(bundle: "com.microsoft.VSCode"))
    }

    @Test func keepsTheLastLinesWithoutTrailingBlanks() {
        let buffer = "$ cat card.txt\nname: Ada Lovelace   \r\nemail: ada@example.com\ncompany: Acme\n$ \n\n\n"
        let (lines, cut) = TerminalText.tail(buffer)
        #expect(lines == ["$ cat card.txt", "name: Ada Lovelace", "email: ada@example.com", "company: Acme", "$"])
        #expect(!cut)
        #expect(TerminalText.lastLine(lines) == "$")
    }

    @Test func keepsAtMostTheLastEightyLinesAndSaysItCut() {
        let buffer = (1...200).map { "line \($0)" }.joined(separator: "\n")
        let (lines, cut) = TerminalText.tail(buffer)
        #expect(lines.count == TerminalText.maxLines)
        #expect(lines.first == "line 121")
        #expect(lines.last == "line 200")
        #expect(cut)
    }

    @Test func keepsTheNewestWhenTheCharactersRunOut() {
        let long = String(repeating: "x", count: 250)
        let buffer = (1...40).map { "\($0) \(long)" }.joined(separator: "\n")
        let (lines, cut) = TerminalText.tail(buffer)
        #expect(lines.last?.hasPrefix("40 ") == true)
        #expect(lines.reduce(0) { $0 + $1.count } <= TerminalText.maxChars)
        #expect(cut)
    }

    @Test func dropsAPartialFirstLineOfABufferEnd() {
        let (lines, cut) = TerminalText.tail("ail: ada@example.com\ncompany: Acme", bufferCut: true)
        #expect(lines == ["company: Acme"])
        #expect(cut)
    }

    @Test func theReadPutsTheTerminalFirst() {
        var other = ReadText()
        other.add("mochi — zsh", path: "")
        let read = ReadText.withTerminal(["name: Ada Lovelace", "company: Acme"], cut: true, then: other)
        #expect(read.lines.map(\.path) == ["terminal", "terminal", ""])
        #expect(read.lines.first?.text == "name: Ada Lovelace")
        #expect(read.cut)
        #expect(!ReadText.withTerminal([], cut: false, then: nil).cut)
    }

    @Test func aScrolledBackTerminalCountsByWhatShows() {
        // Owner retest: Terminal's text area is its whole buffer, 1510x2849 at y -1867, in a 917-high window.
        let m = Mapping(shotW: 1512, shotH: 982, display: DisplayGeometry(id: 1, x: 0, y: 0, widthPt: 1512, heightPt: 982, scale: 1))
        let shown = TerminalText.shown(x: 0, y: -1867, w: 1510, h: 2849, on: m)
        #expect(shown?.rect.y == 0)
        #expect(shown?.rect.h == 982)
        #expect(shown?.area == Double(1510 * 982))
        #expect(TerminalText.shown(x: 0, y: -3000, w: 1510, h: 2849, on: m) == nil)
        #expect(TerminalText.shown(x: 0, y: 0, w: 1, h: 500, on: m) == nil)
    }
}
