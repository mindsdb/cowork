import Testing
@testable import ComputerCore

@Test func rowsAndCellsAreClickedNotPressed() {
    #expect(PressRoute.clicks(role: "AXRow"))
    #expect(PressRoute.clicks(role: "AXCell"))
    #expect(PressRoute.clicks(role: "AXOutlineRow"))
    #expect(!PressRoute.clicks(role: "AXButton"))
    #expect(!PressRoute.clicks(role: "AXLink"))
    #expect(!PressRoute.clicks(role: ""))
}
