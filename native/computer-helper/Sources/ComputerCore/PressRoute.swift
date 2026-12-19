import Foundation

/// How el_press reaches an element. A list's row or cell in a web view
/// (Slack's sidebar channel, a Chromium table) offers AXPress and reports
/// success, yet nothing happens: the page listens for a pointer click. Those
/// take a real click at their centre, but only once that point is shown to be
/// the element itself (the hit test); anything else is pressed through
/// accessibility first.
public enum PressRoute {
    public static let pointerRoles: Set<String> = ["AXRow", "AXCell"]
    /// An outline's row is an AXRow with this subrole; the subrole alone never makes a row.
    public static let pointerSubroles: Set<String> = ["AXOutlineRow"]

    /// Whether a press on an element of `role` (and `subrole`) goes as a pointer click at its centre.
    public static func clicks(role: String, subrole: String = "") -> Bool {
        pointerRoles.contains(role) || (role == "AXRow" && pointerSubroles.contains(subrole))
    }

    /// What to do when the click point was hit-tested: click it, or, when the point is
    /// another element or another app (scrolled under a header, outside the window),
    /// scroll it into view and try again once, then press it through accessibility, else fail.
    public enum Next: Equatable { case click, scrollAndRetry, axPress, fail }

    public static func next(pointIsElement: Bool, scrolled: Bool, canAXPress: Bool) -> Next {
        if pointIsElement { return .click }
        if !scrolled { return .scrollAndRetry }
        return canAXPress ? .axPress : .fail
    }
}
