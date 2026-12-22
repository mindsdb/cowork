import Foundation

/// Where the person's attention is while they speak (contract v1.9): what a
/// snapshot keeps of an element, pure so it is tested apart from the AX reads.
public enum Attention {
    /// The most of a selection a snapshot keeps.
    public static let maxSelection = 500

    /// One element as a snapshot keeps it: its table role and name, and, when
    /// asked, its selected text (never a secure field's), capped.
    public static func element(role axRole: String, subrole: String, title: String, label: String, placeholder: String,
                               identifier: String, selection: String?, range: (location: Int, length: Int)?) -> [String: Any] {
        var out: [String: Any] = [
            "role": ElementNaming.role(axRole, subrole: subrole),
            "name": ElementNaming.capped(ElementNaming.name(title: title, label: label, placeholder: placeholder, identifier: identifier)),
        ]
        if ElementNaming.isSecure(role: axRole, subrole: subrole) {
            out["secure"] = true
            return out
        }
        if let s = selection, !s.isEmpty { out["selection"] = String(s.prefix(maxSelection)) }
        if let r = range, r.location >= 0, r.length > 0 { out["range"] = [r.location, r.length] }
        return out
    }
}
