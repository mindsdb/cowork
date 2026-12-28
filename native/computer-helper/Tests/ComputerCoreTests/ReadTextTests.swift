import Testing
@testable import ComputerCore

struct ReadTextTests {
    @Test func collapsesSkipsRepeatsAndKeepsPaths() {
        var t = ReadText()
        t.add("  Sam   Rivera ", path: "Messages")
        t.add("Sam Rivera", path: "Messages")
        t.add("   ", path: "Messages")
        t.add("Lunch at noon?", path: "Messages > Thread")
        #expect(t.lines == [.init(text: "Sam Rivera", path: "Messages"), .init(text: "Lunch at noon?", path: "Messages > Thread")])
        #expect(!t.cut)
    }

    @Test func capsLinesAndTotal() {
        var t = ReadText()
        t.add(String(repeating: "a", count: 1000), path: "")
        #expect(t.lines[0].text.count == ReadText.maxLineChars)
        #expect(t.lines[0].text.hasSuffix("…"))
        var i = 0
        while t.add("line \(i) " + String(repeating: "b", count: 200), path: "") { i += 1 }
        #expect(t.cut)
        #expect(t.chars <= ReadText.maxChars)
        let more = t.add("more", path: "")
        #expect(!more)
    }

    @Test func capsLineCount() {
        var t = ReadText()
        for i in 0..<(ReadText.maxLines + 10) { t.add("\(i)", path: "") }
        #expect(t.lines.count == ReadText.maxLines)
        #expect(t.cut)
        let json = t.json
        #expect((json["lines"] as? [[String: String]])?.count == ReadText.maxLines)
        #expect(json["cut"] as? Bool == true)
    }

    // ENG-5836, the owner's 17:56 call: Slack's sidebar came first and the newest message (a stats table) was cut.
    @Test func aWindowsTextKeepsItsEnd() {
        var t = ReadText(keep: .end)
        for i in 0..<(ReadText.maxLines + 40) { t.add("sidebar or message \(i)", path: "") }
        t.add("Week Prior Change", path: "Messages")
        #expect(t.cut)
        #expect(t.lines.count <= ReadText.maxLines)
        #expect(t.chars <= ReadText.maxChars)
        #expect(t.lines.last?.text == "Week Prior Change")
        #expect(t.lines.first?.text != "sidebar or message 0")
        var small = ReadText(keep: .end)
        small.add("one", path: "")
        small.add("two", path: "")
        #expect(!small.cut)
        #expect(small.lines.map(\.text) == ["one", "two"])
    }

    @Test func tabStripKeepsTheSelectedAndItsNeighbours() {
        #expect(TabStrip.kept(count: 5, selected: 3) == 0..<5)
        #expect(TabStrip.kept(count: 300, selected: 150) == 145..<155)
        #expect(TabStrip.kept(count: 300, selected: 2) == 0..<10)
        #expect(TabStrip.kept(count: 300, selected: 299) == 290..<300)
        #expect(TabStrip.kept(count: 300, selected: nil) == 0..<10)
        #expect(TabStrip.kept(count: 0, selected: nil) == 0..<0)
    }

    @Test func webContentAttributeByApp() {
        #expect(WebContent.attribute(bundle: "com.google.Chrome") == "AXEnhancedUserInterface")
        #expect(WebContent.attribute(bundle: "company.thebrowser.Browser") == "AXEnhancedUserInterface")
        #expect(WebContent.attribute(bundle: "com.tinyspeck.slackmacgap") == "AXManualAccessibility")
        #expect(WebContent.settle(bundle: "com.brave.Browser") == 3.0)
        #expect(WebContent.settle(bundle: "com.tinyspeck.slackmacgap") == 0.3)
    }
}
