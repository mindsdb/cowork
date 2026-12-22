import CoreGraphics

/// A window step by voice (contract v1.10, ENG-5836): where the window goes, from where it is and the
/// usable area of its display (Quartz global points, top-left origin). Pure: the helper reads and sets
/// the window through Accessibility, this decides the frame.
public enum WindowOp: String, Sendable, CaseIterable {
    case move, resize, frame, tile, maximize, minimize, restore, close, raise

    /// The smallest a window is made: a step never shrinks one to nothing.
    public static let minSide: CGFloat = 120

    /// The frame for a geometry step (move, resize, frame, tile, maximize); nil for the others or a bad ask.
    /// `side` for tile: left, right, top, bottom (halves) or the four quarters (top_left…).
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
