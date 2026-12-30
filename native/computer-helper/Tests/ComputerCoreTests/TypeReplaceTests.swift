import Testing
@testable import ComputerCore

@Test func typingSelectsTheWholeOldValue() {
    #expect(TypeReplace.wholeRange(of: "dana@example.test")! == (0, 17))
    // Counted as accessibility counts: UTF-16 units.
    #expect(TypeReplace.wholeRange(of: "café 👋")! == (0, 7))
    // Nothing to replace in an empty field or a web field's lone newline.
    #expect(TypeReplace.wholeRange(of: "") == nil)
    #expect(TypeReplace.wholeRange(of: "\n") == nil)
}
