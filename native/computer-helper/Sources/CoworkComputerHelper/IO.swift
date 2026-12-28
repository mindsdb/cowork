import Foundation

/// Newline-delimited JSON to Electron main on stdout. Lines are written whole,
/// under a lock, so a response and an event never interleave.
enum Out {
    private static let lock = NSLock()

    static func write(_ object: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: []) else {
            log("could not encode a message")
            return
        }
        data.append(0x0A)
        lock.lock()
        FileHandle.standardOutput.write(data)
        lock.unlock()
    }

    static func respond(_ id: Any, _ result: [String: Any]) {
        write(["id": id, "ok": true, "result": result])
    }

    static func fail(_ id: Any, _ code: String, _ message: String) {
        write(["id": id, "ok": false, "error": code, "message": message])
    }

    static func event(_ name: String, _ fields: [String: Any] = [:]) {
        var o = fields
        o["event"] = name
        write(o)
    }

    /// Diagnostics go to stderr, which main logs. Never a frame, a value or a typed text.
    static func log(_ line: String) {
        FileHandle.standardError.write(Data("[computer-helper] \(line)\n".utf8))
    }
}

/// Seconds since 1970, as the contract's `at` and `captured_at` carry.
func epochNow() -> Double { Date().timeIntervalSince1970 }

extension Optional {
    /// The value, or JSON null.
    var orNull: Any { self.map { $0 as Any } ?? NSNull() }
}
