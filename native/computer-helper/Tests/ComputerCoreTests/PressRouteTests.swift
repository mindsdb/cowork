import Testing
@testable import ComputerCore

@Test func rowsAndCellsAreClickedNotPressed() {
    #expect(PressRoute.clicks(role: "AXRow"))
    #expect(PressRoute.clicks(role: "AXCell"))
    #expect(PressRoute.clicks(role: "AXRow", subrole: "AXOutlineRow"))
    // A subrole is not a role.
    #expect(!PressRoute.clicks(role: "AXOutlineRow"))
    #expect(!PressRoute.clicks(role: "AXButton", subrole: "AXOutlineRow"))
    #expect(!PressRoute.clicks(role: "AXButton"))
    #expect(!PressRoute.clicks(role: ""))
}

@Test func aClickGoesOnlyWhereTheElementIs() {
    #expect(PressRoute.next(pointIsElement: true, scrolled: false, canAXPress: true) == .click)
    // Under a header, the composer or another app: scrolled into view once, hit-tested again.
    #expect(PressRoute.next(pointIsElement: false, scrolled: false, canAXPress: true) == .scrollAndRetry)
    #expect(PressRoute.next(pointIsElement: false, scrolled: true, canAXPress: true) == .axPress)
    #expect(PressRoute.next(pointIsElement: false, scrolled: true, canAXPress: false) == .fail)
}
