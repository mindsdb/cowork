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
}
