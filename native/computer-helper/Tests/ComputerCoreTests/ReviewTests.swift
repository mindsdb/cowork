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
