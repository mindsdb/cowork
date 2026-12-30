import Testing
@testable import ComputerCore

@Suite struct AttentionTests {
    @Test func keepsRoleNameAndSelectionCapped() {
        let e = Attention.element(role: "AXTextField", subrole: "", title: "", label: "Company", placeholder: "", identifier: "",
                                  selection: String(repeating: "a", count: 600), range: (3, 600))
        #expect(e["name"] as? String == "Company")
        #expect((e["selection"] as? String)?.count == Attention.maxSelection)
        #expect(e["range"] as? [Int] == [3, 600])
    }

    @Test func neverASecureFieldsSelection() {
        let e = Attention.element(role: "AXTextField", subrole: "AXSecureTextField", title: "Password", label: "", placeholder: "",
                                  identifier: "", selection: "hunter2", range: (0, 7))
        #expect(e["secure"] as? Bool == true)
        #expect(e["selection"] == nil && e["range"] == nil)
    }

    @Test func noSelectionNoRange() {
        let e = Attention.element(role: "AXButton", subrole: "", title: "Send", label: "", placeholder: "", identifier: "", selection: "", range: (4, 0))
        #expect(e["selection"] == nil && e["range"] == nil)
    }
}
