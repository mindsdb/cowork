import CoreGraphics
import Testing
@testable import ComputerCore

/// The review of PR #2045's proofs, inverted: each asserts the safe behaviour.
@Suite struct ReviewTests {
    @Test func anExtraKeyDoesNotGetPastARefusedChord() {
        #expect(ChordRefusal.isRefused(["cmd", "alt", "shift", "q", "a"]))
        #expect(ChordRefusal.isRefused(["a", "cmd", "shift", "q"]))
        #expect(ChordRefusal.isRefused(["cmd", "ctrl", "shift", "q"]))
        #expect(!ChordRefusal.isRefused(["cmd", "a"]))
        #expect(!ChordRefusal.isRefused(["cmd", "q"]))
        #expect(!ChordRefusal.isRefused(["alt", "shift", "q"]))
    }

    @Test func fnDoesNotGetPastARefusedChord() {
        #expect(ChordRefusal.isRefused(["fn", "ctrl", "cmd", "q"]))
        #expect(ChordRefusal.isRefused(["fn", "cmd", "alt", "esc"]))
    }

    @Test func escTwiceWhileIdleLatchesNothing() {
        var a = InputArbiter()
        var latch = StopLatch()
        for t in [1.0, 1.5] {
            if a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: t), busy: false) == .escape { latch.set(.escape) }
        }
        #expect(latch.pending == nil)
    }

    @Test func anIncompleteOrFailedScanHoldsTheFrame() {
        #expect(MaskDecision.combine([.complete([[1, 2, 3, 4]]), .complete([])]) == .mask([[1, 2, 3, 4]]))
        #expect(MaskDecision.combine([.complete([]), .incomplete]) == .hold("mask_scan_incomplete"))
        #expect(MaskDecision.combine([.failed, .complete([])]) == .hold("ax_read_failed"))
        #expect(MaskDecision.combine([]) == .mask([]))
    }
}

/// The re-review of PR #2045 (at 06f0e601d), each as the safe behaviour.
@Suite struct ReReviewTests {
    @Test func approvingAConfirmIsNotATakeover() {
        var a = InputArbiter()
        var latch = StopLatch()
        // Busy for the whole turn: moving to the pill and clicking Do it.
        for t in [0.0, 0.05, 0.1] {
            if let s = StopGate.latch(a.observe(ObservedInput(kind: .mouseMove, time: t), busy: true), takeoverSuspended: true) { latch.set(s) }
        }
        if let s = StopGate.latch(a.observe(ObservedInput(kind: .mouseDown, time: 0.2), busy: true), takeoverSuspended: true) { latch.set(s) }
        #expect(latch.pending == nil)
    }

    @Test func escTwiceStillStopsWhileTheConfirmWaits() {
        var a = InputArbiter()
        var latch = StopLatch()
        for t in [0.0, 0.4] {
            if let s = StopGate.latch(a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: t), busy: true), takeoverSuspended: true) { latch.set(s) }
        }
        let taken = latch.take()
        #expect(taken == .escape)
    }

    @Test func anAppIsRescannedOnlyWhenItChanged() {
        let key = ScanCache.Key(windows: [[0, 0, 100, 100]], focus: 7)
        #expect(ScanCache.stale(nil, now: key, changed: nil))
        #expect(!ScanCache.stale(key, now: key, changed: nil))
        #expect(!ScanCache.stale(key, now: key, changed: [500, 500, 10, 10]))
        #expect(ScanCache.stale(key, now: key, changed: [50, 50, 10, 10]))
        #expect(ScanCache.stale(key, now: ScanCache.Key(windows: [[0, 0, 100, 100]], focus: 8), changed: nil))
    }

    @Test func onlyTheFrontmostAppHoldsOnAnUnfinishedScan() {
        #expect(ScanCache.settle(.incomplete, frontmost: false, secureFocus: false) == .complete([]))
        #expect(ScanCache.settle(.failed, frontmost: false, secureFocus: false) == .complete([]))
        #expect(ScanCache.settle(.incomplete, frontmost: true, secureFocus: false) == .incomplete)
        #expect(ScanCache.settle(.failed, frontmost: false, secureFocus: true) == .failed)
    }
}

/// Round 3 of the review of PR #2045, each as the safe behaviour.
@Suite struct Round3Tests {
    @Test func aTakeoverBeforeTheConfirmStillStops() {
        var latch = StopLatch()
        var grace = ConfirmGrace()
        latch.set(.userInput)
        grace.set(open: true, now: 5)
        #expect(latch.pending == .userInput)
    }

    @Test func movingAwayRightAfterApprovingIsNotATakeover() {
        var a = InputArbiter()
        var grace = ConfirmGrace()
        var latch = StopLatch()
        grace.set(open: true, now: 9)
        grace.set(open: false, now: 10)  // "Do it"
        for t in [10.0, 10.05, 10.1, 10.4] {
            let d = a.observe(ObservedInput(kind: .mouseMove, time: t), busy: true)
            if let s = StopGate.latch(d, takeoverSuspended: grace.suspended(now: t)) { latch.set(s) }
        }
        #expect(latch.pending == nil)
    }

    @Test func theGraceEndsAfterASecondAndAHalfOrAtTheNextAct() {
        var grace = ConfirmGrace()
        grace.set(open: true, now: 0)
        grace.set(open: false, now: 10)
        #expect(grace.suspended(now: 11.4))
        #expect(!grace.suspended(now: 11.5))
        grace.set(open: true, now: 20)
        grace.set(open: false, now: 21)
        grace.actStarted()
        #expect(!grace.suspended(now: 21.1))
    }

    @Test func escTwiceStopsInTheGrace() {
        var a = InputArbiter()
        var grace = ConfirmGrace()
        var latch = StopLatch()
        grace.set(open: true, now: 0)
        grace.set(open: false, now: 1)
        for t in [1.1, 1.4] {
            let d = a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: t), busy: true)
            if let s = StopGate.latch(d, takeoverSuspended: grace.suspended(now: t)) { latch.set(s) }
        }
        let taken = latch.take()
        #expect(taken == .escape)
    }
}

/// Self-target: the window under a click at any layer, never the talk widget's click-through panel.
@Suite struct WindowStackTests {
    let widget = ListedWindow(pid: 10, layer: 101, bounds: CGRect(x: 0, y: 0, width: 1512, height: 982), alpha: 1, sharing: 0)
    let menu = ListedWindow(pid: 10, layer: 101, bounds: CGRect(x: 100, y: 100, width: 200, height: 300), alpha: 1, sharing: 1)
    let notes = ListedWindow(pid: 20, layer: 0, bounds: CGRect(x: 0, y: 0, width: 800, height: 600), alpha: 1, sharing: 1)
    let cowork = ListedWindow(pid: 10, layer: 0, bounds: CGRect(x: 900, y: 0, width: 600, height: 600), alpha: 1, sharing: 1)

    @Test func ourPopupMenuAboveAnotherAppIsOurs() {
        #expect(WindowStack.ownerAt(CGPoint(x: 150, y: 150), in: [widget, menu, notes, cowork]) == 10)
    }

    @Test func theWidgetsPanelIsLookedThrough() {
        #expect(WindowStack.ownerAt(CGPoint(x: 400, y: 400), in: [widget, menu, notes, cowork]) == 20)
        #expect(WindowStack.ownerAt(CGPoint(x: 1000, y: 100), in: [widget, menu, notes, cowork]) == 10)
    }

    @Test func anInvisibleWindowIsLookedThrough() {
        let ghost = ListedWindow(pid: 30, layer: 3, bounds: CGRect(x: 0, y: 0, width: 800, height: 600), alpha: 0, sharing: 1)
        #expect(WindowStack.ownerAt(CGPoint(x: 10, y: 10), in: [ghost, notes]) == 20)
        #expect(WindowStack.ownerAt(CGPoint(x: 5000, y: 10), in: [ghost, notes]) == nil)
    }
}

/// The windows the person can see (contract v1.4 `windows`), front to back.
@Suite struct VisibleWindowsTests {
    func w(_ pid: Int, _ app: String, _ title: String, layer: Int = 0, alpha: Double = 1, x: Double = 0, width: Double = 800, height: Double = 600) -> [String: Any] {
        ["kCGWindowOwnerPID": pid, "kCGWindowOwnerName": app, "kCGWindowName": title, "kCGWindowLayer": layer,
         "kCGWindowAlpha": alpha, "kCGWindowBounds": ["X": x, "Y": 0.0, "Width": width, "Height": height]]
    }

    @Test func keepsNormalVisibleWindowsInOrder() {
        let listed = WindowStack.appWindows([
            w(1, "Control Center", "", layer: 25),
            w(2, "Slack", "general"),
            w(3, "Ghost", "", alpha: 0),
            w(4, "Tiny", "", width: 20, height: 20),
            w(5, "Safari", "Weather", x: 900),
        ])
        #expect(listed.map(\.app) == ["Slack", "Safari"])
        #expect(listed[0] == VisibleWindow(pid: 2, app: "Slack", title: "general", bounds: CGRect(x: 0, y: 0, width: 800, height: 600)))
    }

    @Test func aWindowWithNoTitleKeepsAnEmptyOne() {
        var row = w(2, "Notes", "")
        row.removeValue(forKey: "kCGWindowName")
        #expect(WindowStack.appWindows([row]).first?.title == "")
    }
}
