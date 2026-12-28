import Testing
@testable import ComputerCore

@Test func mapKeysNameANodeByRoleAndName() {
    #expect(MapKeys.key(role: "AXButton", name: "Send  Now") == "button:send now")
    #expect(MapKeys.key(role: "AXGroup", name: "") == "group")
    #expect(MapKeys.key(role: "AXRow", name: "a/b:c") == "row:a b c")
    #expect(MapKeys.key(role: "", name: "") == "node")
    #expect(MapKeys.key(role: "AXStaticText", name: String(repeating: "x", count: 99)).count == "statictext:".count + 40)
}

@Test func mapKeysSayAMenuShortcut() {
    #expect(MapKeys.shortcut(char: "S", modifiers: 0) == "cmd+s")
    #expect(MapKeys.shortcut(char: "S", modifiers: 1) == "shift+cmd+s")
    #expect(MapKeys.shortcut(char: "F", modifiers: 2 | 4) == "ctrl+option+cmd+f")
    #expect(MapKeys.shortcut(char: "Q", modifiers: 8 | 4) == "ctrl+q")
}
