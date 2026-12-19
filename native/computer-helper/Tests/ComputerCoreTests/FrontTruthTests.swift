import Testing
@testable import ComputerCore

@Suite struct FrontTruthTests {
    @Test func theFocusedAppWinsOverAStaleWorkspace() {
        // Owner retest: `open -a Notes` had Notes in front, NSWorkspace still said Terminal for 4 s.
        #expect(FrontTruth.pick(focused: 30, topWindow: 30, workspace: 20) == 30)
        #expect(FrontTruth.pick(focused: nil, topWindow: 30, workspace: 20) == 30)
        #expect(FrontTruth.pick(focused: nil, topWindow: nil, workspace: 20) == 20)
        #expect(FrontTruth.pick(focused: nil, topWindow: nil, workspace: nil) == nil)
        // The window list isn't read when Accessibility answered.
        var asked = false
        func top() -> Int32? { asked = true; return 40 }
        #expect(FrontTruth.pick(focused: 30, topWindow: top(), workspace: 20) == 30)
        #expect(!asked)
    }

    @Test func runningAppsOnOtherSpacesAreListedAfterTheOnesShown() {
        // Owner retest: one app on this Space, the rest on others or full screen.
        let order = FrontTruth.running(front: 20, onScreen: [20, 40], others: [50, 20, 60, 7, 50], excluded: [7])
        #expect(order == [20, 40, 50, 60])
        #expect(FrontTruth.running(front: 7, onScreen: [], others: [8], excluded: [7]) == [8])
    }
}
