import Foundation

public enum MouseButton: String, Sendable, Equatable { case left, right, middle }

/// One structured command as the helper executes it. Electron main has
/// already mapped frame pixels to global points (Quartz, top-left origin)
/// with the frame's stored geometry; scroll deltas stay in frame pixels, as
/// the contract counts lines from them.
public enum Command: Equatable, Sendable {
    case move(x: Double, y: Double)
    case click(x: Double, y: Double, button: MouseButton, count: Int)
    case drag(x1: Double, y1: Double, x2: Double, y2: Double)
    case scroll(x: Double, y: Double, dx: Int, dy: Int)
    case type(text: String)
    case press(keys: [String])
    case wait(ms: Int)
    case open(target: String)
    case elPress(n: Int)
    case elFocus(n: Int)
    case elType(n: Int, text: String)
    /// v1.11 (ENG-5836, the background lane): the element's value set by Accessibility only: no focus, no click, no keys.
    case elSet(n: Int, text: String)

    public static let maxText = 2000
    public static let maxWaitMs = 10_000
    public static let maxOpen = 200

    public enum DecodeError: Error, Equatable { case bad(String) }

    /// Decodes one command object. Errors read as `bad_command`.
    public static func decode(_ raw: [String: Any]) throws -> Command {
        func num(_ k: String) throws -> Double {
            guard let v = raw[k] as? NSNumber, v.doubleValue.isFinite else { throw DecodeError.bad("\(k) must be a number") }
            return v.doubleValue
        }
        func int(_ k: String) throws -> Int {
            let v = try num(k)
            guard v == v.rounded() else { throw DecodeError.bad("\(k) must be an integer") }
            return Int(v)
        }
        func str(_ k: String, max: Int) throws -> String {
            guard let s = raw[k] as? String else { throw DecodeError.bad("\(k) must be a string") }
            guard s.count <= max else { throw DecodeError.bad("\(k) is longer than \(max) characters") }
            return s
        }
        guard let op = raw["op"] as? String else { throw DecodeError.bad("op is required") }
        switch op {
        case "move": return .move(x: try num("x"), y: try num("y"))
        case "click":
            let b = (raw["button"] as? String) ?? "left"
            guard let button = MouseButton(rawValue: b) else { throw DecodeError.bad("button must be left, right or middle") }
            let count = raw["count"] == nil ? 1 : try int("count")
            guard (1...3).contains(count) else { throw DecodeError.bad("count must be 1 to 3") }
            return .click(x: try num("x"), y: try num("y"), button: button, count: count)
        case "drag": return .drag(x1: try num("x1"), y1: try num("y1"), x2: try num("x2"), y2: try num("y2"))
        case "scroll": return .scroll(x: try num("x"), y: try num("y"), dx: try int("dx"), dy: try int("dy"))
        case "type": return .type(text: try str("text", max: maxText))
        case "press":
            guard let keys = raw["keys"] as? [String], !keys.isEmpty, keys.count <= 6 else {
                throw DecodeError.bad("keys must be a list of 1 to 6 key names")
            }
            var out: [String] = []
            for k in keys {
                guard let n = Keys.normalize(k) else { throw DecodeError.bad("unknown key \(k)") }
                out.append(n)
            }
            return .press(keys: out)
        case "wait":
            let ms = try int("ms")
            guard (0...maxWaitMs).contains(ms) else { throw DecodeError.bad("ms must be 0 to \(maxWaitMs)") }
            return .wait(ms: ms)
        case "open":
            let t = try str("target", max: maxOpen)
            guard !t.trimmingCharacters(in: .whitespaces).isEmpty else { throw DecodeError.bad("target is empty") }
            return .open(target: t)
        case "el_press": return .elPress(n: try int("n"))
        case "el_focus": return .elFocus(n: try int("n"))
        case "el_type": return .elType(n: try int("n"), text: try str("text", max: maxText))
        case "el_set": return .elSet(n: try int("n"), text: try str("text", max: maxText))
        default: throw DecodeError.bad("unknown op \(op)")
        }
    }

    /// The global point a pointer command acts at, for the self-target check.
    public var points: [(Double, Double)] {
        switch self {
        case .click(let x, let y, _, _), .scroll(let x, let y, _, _): return [(x, y)]
        case .drag(let x1, let y1, let x2, let y2): return [(x1, y1), (x2, y2)]
        default: return []
        }
    }
}
