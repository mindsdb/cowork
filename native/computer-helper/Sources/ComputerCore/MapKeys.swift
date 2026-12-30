/// computer-map.1's keys (contract v1.13): how the window read names a node among its siblings, so a ref
/// from one read finds the same element in the next, and a menu item's shortcut as text.
public enum MapKeys {
    /// "AXButton" named "Send" -> "button:send"; no name -> "button". Names are lowercased, spaces collapsed,
    /// at most 40 characters, and ":" and "/" (the key's own separators) dropped.
    public static func key(role: String, name: String) -> String {
        let r = (role.hasPrefix("AX") ? String(role.dropFirst(2)) : role).lowercased()
        let n = name.lowercased().split(whereSeparator: { $0.isWhitespace || $0 == ":" || $0 == "/" }).joined(separator: " ")
        return n.isEmpty ? (r.isEmpty ? "node" : r) : "\(r.isEmpty ? "node" : r):\(n.prefix(40))"
    }

    /// AXMenuItemCmdModifiers as text: 0 is cmd; bit 0 shift, bit 1 option, bit 2 control, bit 3 no cmd.
    public static func shortcut(char: String, modifiers: Int) -> String {
        var parts: [String] = []
        if modifiers & 4 != 0 { parts.append("ctrl") }
        if modifiers & 2 != 0 { parts.append("option") }
        if modifiers & 1 != 0 { parts.append("shift") }
        if modifiers & 8 == 0 { parts.append("cmd") }
        parts.append(char.lowercased())
        return parts.joined(separator: "+")
    }
}
