import Testing
@testable import ComputerCore

@Test func everyPointerKeyOrTypingStepNeedsItsAppInFront() {
    #expect(FrontRule.needsFront([.elPress(n: 3)]))
    #expect(FrontRule.needsFront([.press(keys: ["cmd", "k"])]))
    #expect(FrontRule.needsFront([.elType(n: 2, text: "x")]))
    #expect(FrontRule.needsFront([.wait(ms: 10), .click(x: 1, y: 1, button: .left, count: 1)]))
    #expect(!FrontRule.needsFront([.wait(ms: 10)]))
    #expect(!FrontRule.needsFront([.open(target: "Slack")]))
    #expect(!FrontRule.needsFront([]))
}
