import Testing
@testable import ComputerCore

@Test func harnessGuardIsOffUnlessTheEnvironmentSetsIt() {
    let off = HarnessGuard.from(nil)
    #expect(!off.isOn)
    #expect(off.allows(front: 42))
    #expect(off.allows(front: nil))
    #expect(!HarnessGuard.from("  ").isOn)
}

@Test func harnessGuardLetsInputOutOnlyWithAnAllowedAppInFront() {
    let g = HarnessGuard.from("101, 202,303")
    #expect(g.isOn)
    #expect(g.allows(front: 202))
    #expect(!g.allows(front: 999))
    #expect(!g.allows(front: nil))
}

@Test func harnessGuardSetWithNoPidAllowsNothing() {
    let g = HarnessGuard.from("abc,-4,0")
    #expect(g.isOn)
    #expect(!g.allows(front: 0))
    #expect(!g.allows(front: 1))
}
