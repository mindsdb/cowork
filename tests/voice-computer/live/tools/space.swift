// Harness-only: prints the active Space id (read only, private CGS calls looked up at run time).
import Foundation
typealias ConnFn = @convention(c) () -> Int32
typealias ActiveFn = @convention(c) (Int32) -> UInt64
let h = dlopen(nil, RTLD_NOW)
guard let c = dlsym(h, "CGSMainConnectionID"), let a = dlsym(h, "CGSGetActiveSpace") else { print(0); exit(0) }
let conn = unsafeBitCast(c, to: ConnFn.self)()
print(unsafeBitCast(a, to: ActiveFn.self)(conn))
