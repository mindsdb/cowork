// Harness-only: prints the active Space id (read only, private CGS calls looked up at run time).
// `space go <id>`: goes to that Space on the main display by the person's own Mission Control keys
// (ctrl+left/right), one press at a time, checking the active Space after each; prints the id it
// ended on. It never moves or touches a window.
// `space front <pid>`: makes that process (the harness's own browser, which has no window yet) the active app,
// so arriving on an empty Space doesn't bring up another app and with it the Space its windows are on.
import AppKit
import Foundation
import CoreGraphics
typealias ConnFn = @convention(c) () -> Int32
typealias ActiveFn = @convention(c) (Int32) -> UInt64
typealias SpacesFn = @convention(c) (Int32) -> Unmanaged<CFArray>?
let h = dlopen(nil, RTLD_NOW)
guard let c = dlsym(h, "CGSMainConnectionID"), let a = dlsym(h, "CGSGetActiveSpace") else { print(0); exit(0) }
let conn = unsafeBitCast(c, to: ConnFn.self)()
let active = { unsafeBitCast(a, to: ActiveFn.self)(conn) }
let args = CommandLine.arguments
// `space frontpid`: the active app's pid (read only).
if args.count > 1, args[1] == "frontpid" {
  print(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0)
  exit(0)
}
// `space cursor`: the pointer's place in global points, top-left origin (read only).
if args.count > 1, args[1] == "cursor" {
  let p = CGEvent(source: nil)?.location ?? .zero
  print("\(Int(p.x)) \(Int(p.y))")
  exit(0)
}
if args.count > 2, args[1] == "front", let pid = Int32(args[2]) {
  print(NSRunningApplication(processIdentifier: pid)?.activate(options: []) == true ? "ok" : "no")
  exit(0)
}
typealias WinSpacesFn = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
if args.count > 1, args[1] == "world", let s = dlsym(h, "CGSCopyManagedDisplaySpaces"), let ws = dlsym(h, "CGSCopySpacesForWindows") {
  let displays = (unsafeBitCast(s, to: SpacesFn.self)(conn)?.takeRetainedValue() as? [[String: Any]]) ?? []
  let spaces = displays.flatMap { ($0["Spaces"] as? [[String: Any]]) ?? [] }.compactMap { $0["id64"] as? UInt64 }
  let on = Set(((CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []).compactMap { $0[kCGWindowNumber as String] as? Int })
  var wins: [[String: Any]] = []
  for i in (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? [] {
    guard (i[kCGWindowLayer as String] as? Int) == 0, let id = i[kCGWindowNumber as String] as? Int, let pid = i[kCGWindowOwnerPID as String] as? Int else { continue }
    let of = (unsafeBitCast(ws, to: WinSpacesFn.self)(conn, 7, [id] as CFArray)?.takeRetainedValue() as? [UInt64]) ?? []
    wins.append(["id": id, "pid": pid, "spaces": of, "on": on.contains(id)])
  }
  let data = try! JSONSerialization.data(withJSONObject: ["spaces": spaces, "active": active(), "windows": wins])
  print(String(data: data, encoding: .utf8)!)
  exit(0)
}
if args.count > 2, args[1] == "go", let target = UInt64(args[2]), let s = dlsym(h, "CGSCopyManagedDisplaySpaces") {
  let displays = (unsafeBitCast(s, to: SpacesFn.self)(conn)?.takeRetainedValue() as? [[String: Any]]) ?? []
  let order = ((displays.first?["Spaces"] as? [[String: Any]]) ?? []).compactMap { $0["id64"] as? UInt64 }
  if let ti = order.firstIndex(of: target) {
    var presses = 0
    while active() != target && presses < 16 {
      guard let ci = order.firstIndex(of: active()) else { break }
      let before = active()
      let src = CGEventSource(stateID: .hidSystemState)
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: src, virtualKey: ci < ti ? 124 : 123, keyDown: down)!
        e.flags = [.maskControl, .maskSecondaryFn]
        e.post(tap: .cghidEventTap)
      }
      presses += 1
      var waited = 0
      while active() == before && waited < 40 { usleep(50_000); waited += 1 }
      usleep(250_000)
    }
  }
}
print(active())
