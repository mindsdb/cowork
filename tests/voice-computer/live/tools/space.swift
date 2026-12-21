// Harness-only: prints the active Space id (read only, private CGS calls looked up at run time).
// `space go <id>`: goes to that Space on the main display by the person's own Mission Control keys
// (ctrl+left/right), one press at a time, checking the active Space after each; prints the id it
// ended on. It never moves or touches a window.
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
