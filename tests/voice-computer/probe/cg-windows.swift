// Every user window CoreGraphics lists (all desktops): layer 0, visible (alpha), at least 50 × 50 points,
// owned by a regular app. Ids and whether on screen only: no titles, no owner names. Used by helper-probe.mjs for E4.
import AppKit
import CoreGraphics
import Foundation

let all = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
let onScreen = Set((CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []).compactMap { $0[kCGWindowNumber as String] as? Int })
var out: [[String: Any]] = []
for w in all {
    guard (w[kCGWindowLayer as String] as? Int) == 0, let id = w[kCGWindowNumber as String] as? Int,
          (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
          let pid = w[kCGWindowOwnerPID as String] as? Int,
          NSRunningApplication(processIdentifier: pid_t(pid))?.activationPolicy == .regular else { continue }
    let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
    guard (b["Width"] ?? 0) >= 50, (b["Height"] ?? 0) >= 50 else { continue }
    out.append(["id": id, "on_screen": onScreen.contains(id)])
}
let data = try JSONSerialization.data(withJSONObject: out)
print(String(data: data, encoding: .utf8)!)
