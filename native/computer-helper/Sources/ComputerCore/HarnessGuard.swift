import Foundation

/// Test-harness only (live evals on a real Mac): with COWORK_HARNESS_ALLOW_PIDS set to the
/// harness's own app PIDs plus the app under test ("123,456"), the helper posts no key, typing,
/// paste, click or scroll unless the app in front is one of them, and never activates, opens, steps
/// on, or moves, closes or presses a menu of an app outside them; the step fails `harness_blocked`
/// and the case aborts. So a live case can never reach a window it didn't start. Unset (every
/// install, the product): no guard, nothing changes.
public struct HarnessGuard: Equatable, Sendable {
    public static let envKey = "COWORK_HARNESS_ALLOW_PIDS"
    public let allowed: Set<Int32>?

    public init(allowed: Set<Int32>?) { self.allowed = allowed }

    /// From the environment value: nil or blank means off. A value set but with no PID in it
    /// allows nothing (a harness that meant to guard and got it wrong must not run unguarded).
    public static func from(_ value: String?) -> HarnessGuard {
        guard let value, !value.trimmingCharacters(in: .whitespaces).isEmpty else { return HarnessGuard(allowed: nil) }
        let pids = value.split(whereSeparator: { $0 == "," || $0 == " " }).compactMap { Int32($0) }.filter { $0 > 0 }
        return HarnessGuard(allowed: Set(pids))
    }

    public var isOn: Bool { allowed != nil }

    /// Whether an input event may go out with `front` in front (nil: it can't be told, so no).
    public func allows(front: Int32?) -> Bool {
        guard let allowed else { return true }
        guard let front else { return false }
        return allowed.contains(front)
    }
}
