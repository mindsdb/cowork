import Foundation

/// el_type replaces what the field holds: the caller sends a select-all before it, but a web
/// field can miss that key press and the text lands after the old value. The field's whole text
/// is selected through accessibility first, so the insert replaces it either way.
public enum TypeReplace {
    /// The range (in UTF-16 units, as accessibility counts) that selects all of `before`; nil when empty.
    public static func wholeRange(of before: String) -> (location: Int, length: Int)? {
        let length = before == "\n" ? 0 : before.utf16.count
        return length > 0 ? (0, length) : nil
    }
}
