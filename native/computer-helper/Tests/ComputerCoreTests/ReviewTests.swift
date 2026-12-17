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
            if let s = StopGate.latch(a.observe(ObservedInput(kind: .mouseMove, time: t), busy: true), confirmPending: true) { latch.set(s) }
        }
        if let s = StopGate.latch(a.observe(ObservedInput(kind: .mouseDown, time: 0.2), busy: true), confirmPending: true) { latch.set(s) }
        #expect(latch.pending == nil)
    }

    @Test func escTwiceStillStopsWhileTheConfirmWaits() {
        var a = InputArbiter()
        var latch = StopLatch()
        for t in [0.0, 0.4] {
            if let s = StopGate.latch(a.observe(ObservedInput(kind: .keyDown, keyCode: 53, time: t), busy: true), confirmPending: true) { latch.set(s) }
        }
        let taken = latch.take()
        #expect(taken == .escape)
    }

    @Test func aTakeoverLatchedDuringTheConfirmIsForgotten() {
        var latch = StopLatch()
        latch.set(.userInput)
        latch.forgetTakeover()
        #expect(latch.pending == nil)
        latch.set(.escape)
        latch.forgetTakeover()
        #expect(latch.pending == .escape)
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
