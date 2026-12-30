import Testing
@testable import ComputerCore

@Suite struct MappingTests {
    let display = DisplayGeometry(id: 1, x: 0, y: 0, widthPt: 1512, heightPt: 982, scale: 2)

    @Test func frameSizeCapsTheLongEdge() {
        let (w, h) = Mapping.frameSize(widthPt: 1512, heightPt: 982, scale: 2, maxEdge: 1280)
        #expect(w == 1280)
        #expect(h == 831)
    }

    @Test func contractFormula() {
        let m = Mapping(shotW: 1280, shotH: 832, display: display)
        let p = m.toGlobal(640, 400)
        #expect(p.x == ((0 + 640.5 * 1512 / 1280) * 10).rounded() / 10)
        #expect(p.y == ((0 + 400.5 * 982 / 832) * 10).rounded() / 10)
    }

    @Test func secondaryDisplayOffsets() {
        let m = Mapping(shotW: 1000, shotH: 500, display: DisplayGeometry(id: 2, x: -1000, y: 100, widthPt: 1000, heightPt: 500, scale: 1))
        let p = m.toGlobal(0, 0)
        #expect(p.x == -999.5)
        #expect(p.y == 100.5)
        #expect(m.toShot(-999.5, 100.5)! == (0, 0))
        #expect(m.toShot(5, 5) == nil)
    }

    @Test func outOfBoundsIsRejectedNotClamped() {
        let m = Mapping(shotW: 1280, shotH: 832, display: display)
        #expect(m.onFrame(0, 0))
        #expect(!m.onFrame(1280, 10))
        #expect(!m.onFrame(-1, 10))
    }
}

@Suite struct EventPlanTests {
    @Test func scrollLines() {
        #expect(EventPlanner.lines(-400) == 10)
        #expect(EventPlanner.lines(400) == -10)
        #expect(EventPlanner.lines(5) == -1)
        #expect(EventPlanner.lines(-5) == 1)
        #expect(EventPlanner.lines(0) == 0)
    }

    @Test func typeChunksOfTwentyUnitsNeverSplitACharacter() {
        let text = String(repeating: "a", count: 19) + "😀" + "b"
        let chunks = EventPlanner.chunks(text)
        #expect(chunks.count == 2)
        #expect(chunks[0].utf16.count == 19)
        #expect(chunks[1] == "😀b")
        #expect(EventPlanner.chunks(String(repeating: "x", count: 45)).map(\.count) == [20, 20, 5])
    }

    @Test func clickPlansDownUpPerCount() {
        let evs = EventPlanner.plan(.click(x: 10, y: 20, button: .right, count: 2))
        // The pointer rests before the first press, and each press is held (a browser ignored them sent at once).
        #expect(evs.map(\.kind) == [.mouseMove, .sleep, .mouseDown, .sleep, .mouseUp, .mouseDown, .sleep, .mouseUp])
        #expect(evs[5].clickState == 2)
        #expect(evs[2].button == .right)
        #expect(evs[1].ms == EventPlanner.pointerSettleMs)
    }

    @Test func scrollRestsThePointerFirst() {
        let evs = EventPlanner.plan(.scroll(x: 5, y: 6, dx: 0, dy: 400))
        #expect(evs.map(\.kind) == [.mouseMove, .sleep, .scroll])
        #expect(evs[2].dy == -10)
    }

    @Test func dragHasEightSteps() {
        let evs = EventPlanner.plan(.drag(x1: 0, y1: 0, x2: 80, y2: 80))
        #expect(evs.filter { $0.kind == .mouseDrag }.count == 8)
        #expect(evs.last?.kind == .mouseUp)
        #expect(evs.last?.x == 80)
    }

    @Test func pressHoldsModifiersAroundTheKey() {
        let evs = EventPlanner.plan(.press(keys: ["cmd", "shift", "t"]))
        #expect(evs.map(\.kind) == [.keyDown, .keyDown, .keyDown, .keyUp, .keyUp, .keyUp])
        #expect(evs[2].flags == Keys.flags(for: ["cmd", "shift"]))
        #expect(evs.last?.flags == 0)
    }

    @Test func heldInputReleasesButtonThenKeys() {
        var held = HeldInput()
        held.note(OSEvent(.keyDown, key: "shift"))
        held.note(OSEvent(.mouseDown, x: 5, y: 6))
        let evs = held.releaseAll()
        #expect(evs.map(\.kind) == [.mouseUp, .keyUp])
        #expect(held.isEmpty)
    }
}

@Suite struct CommandTests {
    @Test func decodesEveryOp() throws {
        #expect(try Command.decode(["op": "click", "x": 1, "y": 2]) == .click(x: 1, y: 2, button: .left, count: 1))
        #expect(try Command.decode(["op": "press", "keys": ["Command", "opt", "q"]]) == .press(keys: ["cmd", "alt", "q"]))
        #expect(try Command.decode(["op": "el_type", "n": 3, "text": "hi"]) == .elType(n: 3, text: "hi"))
        #expect(try Command.decode(["op": "el_set", "n": 4, "text": "Lighthouse"]) == .elSet(n: 4, text: "Lighthouse"))
        #expect(EventPlanner.plan(.elSet(n: 4, text: "x")).isEmpty)
        #expect(!FrontRule.needsFront([.elSet(n: 4, text: "x")]))
        #expect(try Command.decode(["op": "wait", "ms": 300]) == .wait(ms: 300))
    }

    @Test func refusesBadCommands() {
        #expect(throws: Command.DecodeError.self) { try Command.decode(["op": "click", "x": 1, "y": 2, "count": 4]) }
        #expect(throws: Command.DecodeError.self) { try Command.decode(["op": "wait", "ms": 10_001]) }
        #expect(throws: Command.DecodeError.self) { try Command.decode(["op": "type", "text": String(repeating: "a", count: 2001)]) }
        #expect(throws: Command.DecodeError.self) { try Command.decode(["op": "press", "keys": ["hyper"]]) }
        #expect(throws: Command.DecodeError.self) { try Command.decode(["op": "eval"]) }
    }
}

@Suite struct ChordTests {
    @Test func refusesSessionChordsInAnyOrderOrSpelling() {
        #expect(ChordRefusal.isRefused(["cmd", "ctrl", "q"]))
        #expect(ChordRefusal.isRefused(["Command", "Shift", "Q"]))
        #expect(ChordRefusal.isRefused(["opt", "cmd", "esc"]))
        #expect(ChordRefusal.isRefused(["cmd", "option", "shift", "escape"]))
        #expect(ChordRefusal.isRefused(["ctrl", "cmd", "power"]))
        #expect(ChordRefusal.isRefused(["ctrl", "alt", "cmd", "eject"]))
    }

    @Test func allowsOrdinaryShortcuts() {
        #expect(!ChordRefusal.isRefused(["cmd", "q"]))
        #expect(!ChordRefusal.isRefused(["cmd", "shift", "t"]))
    }

    @Test func refusesTypingWithCmdOrCtrlHeld() {
        #expect(ChordRefusal.typingRefused(held: ["cmd"]))
        #expect(ChordRefusal.typingRefused(held: ["control"]))
        #expect(!ChordRefusal.typingRefused(held: ["shift"]))
    }
}

@Suite struct ElementTests {
    func entry(_ role: String, enabled: Bool = true, layer: String? = nil, x: Int, y: Int, actionable: Bool = true) -> ElementEntry<Int> {
        ElementEntry(item: ElementItem(role: role, name: role, value: nil, enabled: enabled, layer: layer, dialog: nil, x: x, y: y, w: 10, h: 10),
                     actionable: actionable, snapshot: ElementSnapshot(role: role, name: role, frame: [0, 0, 1, 1], enabled: enabled, pid: 1), ref: 0)
    }

    @Test func layersFirstThenActionableThenReadingOrder() {
        let items = [
            entry("text", x: 0, y: 0, actionable: false),
            entry("button", enabled: false, x: 0, y: 0),
            entry("b2", x: 50, y: 100),
            entry("b1", x: 10, y: 100),
            entry("sheetButton", layer: "sheet", x: 500, y: 500),
        ]
        let (out, cut) = ElementOrdering.numbered(items, limit: 150)
        #expect(out.map(\.item.role) == ["sheetButton", "b1", "b2", "button", "text"])
        #expect(out.map(\.item.n) == [1, 2, 3, 4, 5])
        #expect(!cut)
    }

    @Test func pathKeepsTheLastThreeContainersOutermostFirst() {
        #expect(ElementNaming.path([]) == "")
        #expect(ElementNaming.path(["Sound"]) == "Sound")
        #expect(ElementNaming.path(["System Settings", "Sound", "Output", "Devices"]) == "Sound > Output > Devices")
        #expect(ElementNaming.pathRoles.contains("AXGroup"))
        #expect(!ElementNaming.pathRoles.contains("AXButton"))
    }

    @Test func generatedIdentifiersNameNothing() {
        #expect(ElementNaming.name(title: "", label: "", placeholder: "", identifier: "_NS:179") == "")
        #expect(ElementNaming.name(title: "", label: "", placeholder: "", identifier: "searchField") == "searchField")
        #expect(ElementNaming.name(title: "Send", label: "", placeholder: "", identifier: "_NS:12") == "Send")
    }

    @Test func itemJSONCarriesItsPath() {
        let item = ElementItem(role: "button", name: "Mute", value: nil, enabled: true, layer: nil, dialog: nil,
                               x: 1, y: 2, w: 3, h: 4, path: "Sound > Output")
        #expect(item.json["path"] as? String == "Sound > Output")
        let bare = ElementItem(role: "button", name: "OK", value: nil, enabled: true, layer: nil, dialog: nil, x: 1, y: 2, w: 3, h: 4)
        #expect(bare.json["path"] as? String == "")
    }

    @Test func capsAt150() {
        let items = (0..<200).map { entry("b\($0)", x: $0, y: 0) }
        let (out, cut) = ElementOrdering.numbered(items)
        #expect(out.count == 150)
        #expect(cut)
    }

    @Test func staleCheck() {
        let then = ElementSnapshot(role: "AXButton", name: "Send", frame: [10, 10, 60, 24], enabled: true, pid: 5)
        #expect(ElementCheck.changed(then, then) == nil)
        var moved = then
        moved.frame[0] += 0.9
        #expect(ElementCheck.changed(then, moved) == nil)
        moved.frame[0] += 0.5
        #expect(ElementCheck.changed(then, moved) != nil)
        var renamed = then
        renamed.name = "Delete"
        #expect(ElementCheck.changed(then, renamed) != nil)
        var other = then
        other.pid = 6
        #expect(ElementCheck.changed(then, other) != nil)
        #expect(ElementCheck.changed(then, nil) != nil)
    }

    @Test func namingAndSecureRule() {
        #expect(ElementNaming.role("AXButton") == "button")
        #expect(ElementNaming.role("AXTextField", subrole: "AXSearchField") == "searchfield")
        #expect(ElementNaming.role("AXButton", subrole: "AXZoomButton") == "window_button")
    }

    @Test func severalCopiesOfAnAppPickTheOneInUse() {
        #expect(FrontTruth.instance([7], front: nil, onScreen: [], windowOrder: []) == 7)
        #expect(FrontTruth.instance([7, 9], front: 9, onScreen: [7], windowOrder: [7]) == 9)
        #expect(FrontTruth.instance([7, 9], front: 3, onScreen: [3, 9], windowOrder: [7]) == 9)
        #expect(FrontTruth.instance([7, 9], front: nil, onScreen: [], windowOrder: [4, 9, 7]) == 9)
        #expect(FrontTruth.instance([7, 9], front: nil, onScreen: [], windowOrder: []) == 7)
        #expect(ElementNaming.role("AXButton", subrole: "AXFullScreenButton") == "window_button")
        #expect(ElementNaming.role("AXButton", subrole: "AXCloseButton") == "window_button")
        #expect(ElementNaming.name(title: "", label: "", placeholder: "Search", identifier: "x") == "Search")
        #expect(ElementNaming.capped(String(repeating: "a", count: 80)).count == 60)
        #expect(ElementNaming.isSecure(role: "AXTextField", subrole: "AXSecureTextField"))
        #expect(ElementNaming.layer(role: "AXGroup", subrole: "AXApplicationDialog") == "dialog")
    }

    @Test func storeKeepsTheLastEight() {
        var store = ElementTableStore<Int>(capacity: 8)
        for i in 0..<10 { store.add(id: "t\(i)", pid: 1, entries: [entry("b", x: 0, y: 0)]) }
        #expect(!store.has("t1"))
        #expect(store.has("t2"))
        var ring = Ring<String>(capacity: 8)
        for i in 0..<10 { ring.add(i, "f\(i)") }
        #expect(ring.get(1) == nil)
        #expect(ring.get(9) == "f9")
    }
}

@Suite struct ArbiterTests {
    @Test func escapeTwiceWithinASecondStops() {
        var a = InputArbiter()
        #expect(a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: 0), busy: true) == .userInput)
        #expect(a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: 0.9), busy: true) == .escape)
        #expect(a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: 3), busy: true) == .userInput)
        #expect(a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: 4.5), busy: true) == .userInput)
    }

    @Test func takeoverOnlyWhileBusy() {
        var a = InputArbiter()
        #expect(a.observe(ObservedInput(kind: .mouseDown, time: 0), busy: false) == .ignore)
        #expect(a.observe(ObservedInput(kind: .mouseDown, time: 0), busy: true) == .userInput)
        #expect(a.observe(ObservedInput(kind: .scroll, time: 0), busy: true) == .userInput)
        #expect(a.observe(ObservedInput(kind: .keyUp, time: 0), busy: true) == .ignore)
    }

    @Test func ignoresOurOwnTaggedEvents() {
        var a = InputArbiter()
        #expect(a.observe(ObservedInput(kind: .mouseDown, userData: coworkEventTag, time: 0), busy: true) == .ignore)
        #expect(coworkEventTag == 0x434F574B)
    }

    @Test func threeMovesInAQuarterSecond() {
        var a = InputArbiter()
        #expect(a.observe(ObservedInput(kind: .mouseMove, time: 0), busy: true) == .ignore)
        #expect(a.observe(ObservedInput(kind: .mouseMove, time: 0.1), busy: true) == .ignore)
        #expect(a.observe(ObservedInput(kind: .mouseMove, time: 0.2), busy: true) == .userInput)
        var b = InputArbiter()
        _ = b.observe(ObservedInput(kind: .mouseMove, time: 0), busy: true)
        _ = b.observe(ObservedInput(kind: .mouseMove, time: 0.3), busy: true)
        #expect(b.observe(ObservedInput(kind: .mouseMove, time: 0.6), busy: true) == .ignore)
    }

    @Test func unchangedModifierStateIsIgnored() {
        var a = InputArbiter()
        #expect(a.observe(ObservedInput(kind: .flagsChanged, time: 0, flags: 0), busy: true) == .ignore)
        #expect(a.observe(ObservedInput(kind: .flagsChanged, time: 0, flags: 0x10_0000), busy: true) == .userInput)
    }
}

@Suite struct ShortcutTests {
    @Test func parsesAndMatches() {
        let s = Shortcut("ctrl+space")!
        #expect(s.keyCode == 49)
        #expect(s.carbonModifiers == 0x1000)
        #expect(s.matches(keyCode: 49, flags: 0x0004_0000))
        #expect(!s.matches(keyCode: 49, flags: 0x0004_0000 | 0x0002_0000))
        #expect(Shortcut("space") == nil)
        #expect(Shortcut("ctrl+shift") == nil)
        #expect(Shortcut("cmd+alt+space")?.modifiers == ["cmd", "alt"])
    }

    @Test func talkTrackerDownAndUp() {
        var t = TalkTracker(shortcut: Shortcut("ctrl+space")!)
        #expect(t.keyDown(code: 49, flags: 0x0004_0000, isRepeat: false) == .down)
        #expect(t.keyDown(code: 49, flags: 0x0004_0000, isRepeat: true) == nil)
        #expect(t.keyUp(code: 49) == .up)
        #expect(t.keyDown(code: 49, flags: 0x0004_0000, isRepeat: false) == .down)
        #expect(t.flagsChanged(0) == .up)
    }
}

@Suite struct FrameGateTests {
    @Test func reportsTheChangedRect() {
        var gate = FrameGate()
        let blank = [UInt8](repeating: 0, count: FrameGate.cols * FrameGate.rows)
        #expect(gate.feed(blank, width: 1280, height: 800) == [0, 0, 1280, 800])
        #expect(gate.feed(blank, width: 1280, height: 800) == nil)
        var next = blank
        next[10 * FrameGate.cols + 20] = 200
        #expect(gate.feed(next, width: 1280, height: 800) == [100, 50, 5, 5])
    }
}

@Suite struct StopLatchTests {
    @Test func escapeTwiceIsReportedOnceByTheNextObserve() {
        var arbiter = InputArbiter()
        var latch = StopLatch()
        for t in [0.0, 0.5] {
            if arbiter.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: t), busy: true) == .escape { latch.set(.escape) }
        }
        #expect(latch.pending == .escape)
        let first = latch.take()
        let second = latch.take()
        #expect(first == .escape)
        #expect(second == nil)
    }

    @Test func escapeWinsOverAnEarlierStop() {
        var latch = StopLatch()
        let fresh = latch.set(.userInput)
        let again = latch.set(.stopRequest)
        #expect(fresh)
        #expect(!again)
        #expect(latch.pending == .userInput)
        latch.set(.escape)
        let taken = latch.take()
        #expect(taken == .escape)
    }
}

/// The owner's "double ESC doesn't work": Esc twice stops everything whenever a call is live or voice work is
/// pending, not only while a step acts; and the first Esc of a pair never uses the pair up.
@Suite struct EscTwiceTests {
    private func esc(_ a: inout InputArbiter, _ t: Double, busy: Bool = false, armed: Bool = false) -> InputArbiter.Decision {
        a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: t), busy: busy, armed: armed)
    }
    @Test func aLiveIdleCallOrPendingWorkStopsOnEscTwice() {
        var a = InputArbiter()
        let d1 = esc(&a, 0, armed: true)
        #expect(d1 == .ignore)
        let d2 = esc(&a, 0.4, armed: true)
        #expect(d2 == .escape)
    }
    @Test func aSingleEscStopsNothingAndNoCallNoWorkIsTheKeyAsUsual() {
        var a = InputArbiter()
        let d3 = esc(&a, 0, armed: true)
        #expect(d3 == .ignore)
        let d4 = esc(&a, 3, armed: true)
        #expect(d4 == .ignore)
        var idle = InputArbiter()
        let d5 = esc(&idle, 0)
        #expect(d5 == .ignore)
        let d6 = esc(&idle, 0.3)
        #expect(d6 == .ignore)
    }
    @Test func theSecondEscCountsAfterTheFirstEndedTheStep() {
        // The first Esc is a takeover while a step acts; the step stops, nothing is busy, the call already ended.
        var a = InputArbiter()
        let d7 = esc(&a, 0, busy: true)
        #expect(d7 == .userInput)
        let d8 = esc(&a, 0.5)
        #expect(d8 == .escape)
        var latch = StopLatch()
        let s9 = latch.set(.userInput)
        #expect(s9)
        let s10 = latch.set(.escape)
        #expect(s10)
        let s11 = latch.set(.escape)
        #expect(!s11)
    }
}

@Suite struct WindowScopeTests {
    @Test func walksTheWindowInFrontAndWhatFloatsOnItOnlyNamingTheOthers() {
        // Two Chrome windows and a dialog: the front one and the dialog are read, the other is named.
        let (walked, named) = WindowScope.split(count: 3, transient: [2])
        #expect(walked == [0, 2])
        #expect(named == [1])
        #expect(WindowScope.split(count: 1, transient: []) == ([0], []))
        #expect(WindowScope.split(count: 0, transient: []) == ([], []))
        // A dialog window in front: it and the window it belongs to are read.
        #expect(WindowScope.split(count: 3, transient: [0]) == ([0, 1], [2]))
    }

    @Test func namesAtMostTenOtherWindowsByTitle() {
        let (_, named) = WindowScope.split(count: 15, transient: [])
        #expect(named.count == WindowScope.maxNamed)
        #expect(WindowScope.titles(["Signup form - Google Chrome", "", "  Docs  "]) == ["Signup form - Google Chrome", "Docs"])
    }
}

@Test func theFocusedElementSaysSoAndNoOtherDoes() {
    var item = ElementItem(role: "textarea", name: "Notes", value: nil, enabled: true, layer: nil, dialog: nil, x: 1, y: 1, w: 2, h: 2)
    #expect(item.json["focused"] == nil)
    item.focused = true
    #expect(item.json["focused"] as? Bool == true)
}

@Test func aSwitchIsListedAsASwitchNotACheckbox() {
    #expect(ElementNaming.role("AXCheckBox", subrole: "AXSwitch") == "switch")
    #expect(ElementNaming.role("AXCheckBox") == "checkbox")
}
