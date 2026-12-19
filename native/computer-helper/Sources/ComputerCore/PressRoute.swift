import Foundation

/// How el_press reaches an element. A list's row or cell in a web view
/// (Slack's sidebar channel, a Chromium table) offers AXPress and reports
/// success, yet nothing happens: the page listens for a pointer click. Those
/// take a real click at their centre; anything else is pressed through
/// accessibility first.
public enum PressRoute {
    public static let pointerFirst: Set<String> = ["AXRow", "AXCell", "AXOutlineRow"]

    /// Whether a press on an element of `role` goes as a pointer click at its centre.
    public static func clicks(role: String) -> Bool { pointerFirst.contains(role) }
}
