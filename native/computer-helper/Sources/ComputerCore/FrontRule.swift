import Foundation

/// The one rule for every step on a table's app: it is in front before
/// anything reaches it. A real click lands on whatever window is on top, and
/// keys and typing go to the frontmost app, so a step on an app behind Cowork
/// would reach Cowork (or nothing) instead.
public enum FrontRule {
    /// How long activation may take, Space switch included.
    public static let activateTimeout: TimeInterval = 1.5
    /// After a real activation, for the key window to take the keyboard.
    public static let settle: TimeInterval = 0.3
    /// How often frontmost is read while waiting.
    public static let pollInterval: TimeInterval = 0.05

    /// Whether a batch must have its table's app in front: anything but waiting
    /// and opening an app (which brings its own app up).
    public static func needsFront(_ commands: [Command]) -> Bool {
        commands.contains { cmd in
            switch cmd {
            case .wait, .open, .elSet: return false  // v1.11: a background set never brings the app to the front
            default: return true
            }
        }
    }
}
