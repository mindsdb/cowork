import CoreGraphics

/// A window step by voice (contract v1.10, ENG-5836): where the window goes, from where it is and the
/// usable area of its display (Quartz global points, top-left origin). Pure: the helper reads and sets
/// the window through Accessibility, this decides the frame.
public enum WindowOp: String, Sendable, CaseIterable {
    case move, resize, frame, tile, maximize, minimize, restore, close, raise

    /// The smallest a window is made: a step never shrinks one to nothing.
    public static let minSide: CGFloat = 120

    /// The frame for a geometry step (move, resize, frame, tile, maximize); nil for the others or a bad ask.
    /// `side` for tile: left, right, top, bottom (halves), the four quarters (top_left…), or center, bigger, smaller
    /// (the window as it is, centred; a quarter bigger or a fifth smaller about its own centre), always kept on its display.
    public func frame(current: CGRect, visible: CGRect, x: Double?, y: Double?, width: Double?, height: Double?, side: String?) -> CGRect? {
        var out: CGRect
        switch self {
        case .move:
            guard let x, let y else { return nil }
            out = CGRect(x: x, y: y, width: current.width, height: current.height)
        case .resize:
            guard let width, let height else { return nil }
            out = CGRect(x: current.minX, y: current.minY, width: width, height: height)
        case .frame:
            guard let x, let y, let width, let height else { return nil }
            out = CGRect(x: x, y: y, width: width, height: height)
        case .maximize:
            out = visible
        case .tile:
            let v = visible, hw = v.width / 2, hh = v.height / 2
            switch side ?? "" {
            case "left": out = CGRect(x: v.minX, y: v.minY, width: hw, height: v.height)
            case "right": out = CGRect(x: v.minX + hw, y: v.minY, width: hw, height: v.height)
            case "top": out = CGRect(x: v.minX, y: v.minY, width: v.width, height: hh)
            case "bottom": out = CGRect(x: v.minX, y: v.minY + hh, width: v.width, height: hh)
            case "top_left": out = CGRect(x: v.minX, y: v.minY, width: hw, height: hh)
            case "top_right": out = CGRect(x: v.minX + hw, y: v.minY, width: hw, height: hh)
            case "bottom_left": out = CGRect(x: v.minX, y: v.minY + hh, width: hw, height: hh)
            case "bottom_right": out = CGRect(x: v.minX + hw, y: v.minY + hh, width: hw, height: hh)
            case "center", "bigger", "smaller":
                let scale: CGFloat = side == "bigger" ? 1.25 : side == "smaller" ? 0.8 : 1
                let w = min(max(current.width * scale, Self.minSide), v.width), h = min(max(current.height * scale, Self.minSide), v.height)
                let mid = side == "center" ? CGPoint(x: v.midX, y: v.midY) : CGPoint(x: current.midX, y: current.midY)
                // Centred where it was (or on the display), then moved back onto the display where it would spill off.
                out = CGRect(x: min(max(mid.x - w / 2, v.minX), v.maxX - w), y: min(max(mid.y - h / 2, v.minY), v.maxY - h), width: w, height: h)
            default: return nil
            }
        default:
            return nil
        }
        guard out.origin.x.isFinite, out.origin.y.isFinite, out.width.isFinite, out.height.isFinite else { return nil }
        // Never smaller than the floor, never bigger than the display's usable area.
        out.size.width = min(max(out.width, Self.minSide), visible.width)
        out.size.height = min(max(out.height, Self.minSide), visible.height)
        return out.integral
    }

    /// Whether a window took the frame it was sent (within a few points: an app may round, or keep a minimum).
    /// A window that kept its own size or place did not, and the step is not said done.
    public static func settled(want: CGRect, got: CGRect, tolerance: CGFloat = 24) -> Bool {
        abs(want.minX - got.minX) <= tolerance && abs(want.minY - got.minY) <= tolerance
            && abs(want.width - got.width) <= tolerance && abs(want.height - got.height) <= tolerance
    }
}

/// The menu item a path names (["Format", "Font", "Bold"]), matched by title without case or a trailing
/// ellipsis: the index at each level, or nil where the path stops matching.
public func menuPathIndexes(_ path: [String], titles: (_ level: Int, _ chosen: [Int]) -> [String]) -> [Int]? {
    let clean = { (s: String) in s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").lowercased() }
    var chosen: [Int] = []
    for (level, name) in path.enumerated() {
        let want = clean(name)
        guard !want.isEmpty, let i = titles(level, chosen).firstIndex(where: { clean($0) == want }) else { return nil }
        chosen.append(i)
    }
    return chosen.isEmpty ? nil : chosen
}
