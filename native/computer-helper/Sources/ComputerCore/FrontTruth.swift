import Foundation

/// Which app is in front, and which apps run (ENG-5770 owner retest).
///
/// NSWorkspace's frontmost app follows activation notifications, and in the
/// helper it lagged `open -a` by up to 400 ms, for Notes more than 4 s: a
/// switch that had worked read as one that hadn't. The app Accessibility says
/// has focus is the truth; the owner of the topmost normal window stands in
/// when Accessibility can't say; the workspace's answer is the last resort.
public enum FrontTruth {
    /// Each answer is asked only when the ones before it have none (each costs a system call).
    public static func pick(focused: @autoclosure () -> Int32?, topWindow: @autoclosure () -> Int32?, workspace: @autoclosure () -> Int32?) -> Int32? {
        focused() ?? topWindow() ?? workspace()
    }

    /// The apps that run, as pids, each once and none `excluded`: the front one
    /// first, then those with a window on this Space (front to back), then the
    /// rest (on other Spaces, full screen, minimised or hidden) as given.
    public static func running(front: Int32?, onScreen: [Int32], others: [Int32], excluded: Set<Int32>) -> [Int32] {
        var seen = excluded
        var out: [Int32] = []
        for pid in (front.map { [$0] } ?? []) + onScreen + others where !seen.contains(pid) {
            seen.insert(pid)
            out.append(pid)
        }
        return out
    }

    /// Of several running copies of one app (`open -n`), the one an app name means: the front one,
    /// then one with a window on this Space, then the one whose window is highest in the window
    /// list (the most recently used), then the first. ENG-5836: by name alone a step reached
    /// another copy and brought its hidden windows back.
    public static func instance(_ candidates: [Int32], front: Int32?, onScreen: [Int32], windowOrder: [Int32]) -> Int32? {
        guard candidates.count > 1 else { return candidates.first }
        if let front, candidates.contains(front) { return front }
        if let here = onScreen.first(where: candidates.contains) { return here }
        if let recent = windowOrder.first(where: candidates.contains) { return recent }
        return candidates.first
    }
}

/// Which running copies of an app a step may target (NSApplication.ActivationPolicy raw values:
/// 0 regular, 1 accessory, 2 prohibited). A background-only copy (prohibited: a headless browser
/// someone's test runs, a daemon) has no window to act on, so it never counts; with a regular copy
/// running, an accessory one doesn't either.
public enum AppCopies {
    public static func targetable<T>(_ copies: [T], policy: (T) -> Int) -> [T] {
        let withUI = copies.filter { policy($0) != 2 }
        let regular = withUI.filter { policy($0) == 0 }
        return regular.isEmpty ? withUI : regular
    }
}
