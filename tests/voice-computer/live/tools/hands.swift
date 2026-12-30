// Harness-only tool (never shipped): moves the mouse, and saves / restores the clipboard whole (every item, every type).
//   hands move <x> <y>          the pointer to a global point (CGEvent mouseMoved: no click)
//   hands where                 the pointer's global point (read only)
//   hands click <x> <y>         a left click at a global point (callers check it is inside a harness window first)
//   hands save <file>           the clipboard's items to <file> (a property list; the caller deletes it after restore)
//   hands restore <file>        the clipboard back from <file>
//   hands text                  the clipboard's plain text (for checking test values only)
//   hands set <text>            the clipboard to a test value
//   hands find <pid> <prefix> <label> [role]  the centre of an element in a harness window (role defaults to AXTextField;
//                               other roles match a label contained in the element's description, title or value)
import AppKit
import ApplicationServices
/// The centre of the first element whose description or title is `label`, inside the app's window whose title starts with `prefix` (read only).
func find(pid: pid_t, prefix: String, label: String, role want: String = "AXTextField") -> CGPoint? {
    let app = AXUIElementCreateApplication(pid)
    func attr(_ e: AXUIElement, _ k: String) -> AnyObject? { var v: AnyObject?; return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil }
    guard let wins = attr(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
    for w in wins where ((attr(w, kAXTitleAttribute) as? String) ?? "").hasPrefix(prefix) {
        var queue: [AXUIElement] = [w]; var seen = 0
        while !queue.isEmpty && seen < 4000 {
            let e = queue.removeFirst(); seen += 1
            let d = (attr(e, kAXDescriptionAttribute) as? String) ?? (attr(e, kAXTitleAttribute) as? String) ?? ""
            let role = (attr(e, kAXRoleAttribute) as? String) ?? ""
            let names = [d, (attr(e, kAXTitleAttribute) as? String) ?? "", (attr(e, kAXValueAttribute) as? String) ?? ""].map { $0.lowercased() }
            let hit = want == "AXTextField" ? d == label : names.contains { !$0.isEmpty && $0.contains(label.lowercased()) }
            if hit && role == want, let pv = attr(e, kAXPositionAttribute), let sv = attr(e, kAXSizeAttribute) {
                var pt = CGPoint.zero; var sz = CGSize.zero
                AXValueGetValue(pv as! AXValue, .cgPoint, &pt); AXValueGetValue(sv as! AXValue, .cgSize, &sz)
                return CGPoint(x: pt.x + sz.width / 2, y: pt.y + sz.height / 2)
            }
            queue += (attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
    }
    return nil
}
let a = CommandLine.arguments
let pb = NSPasteboard.general
switch a.count > 1 ? a[1] : "" {
case "move":
    let p = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
case "where":
    let p = CGEvent(source: nil)?.location ?? .zero
    print(Int(p.x), Int(p.y))
case "click":
    let p = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
case "save":
    let items: [[String: Data]] = (pb.pasteboardItems ?? []).map { item in
        var d: [String: Data] = [:]
        for t in item.types { if let v = item.data(forType: t) { d[t.rawValue] = v } }
        return d
    }
    let data = try! PropertyListSerialization.data(fromPropertyList: items, format: .binary, options: 0)
    FileManager.default.createFile(atPath: a[2], contents: data, attributes: [.posixPermissions: 0o600])
    print(items.count)
case "restore":
    let data = FileManager.default.contents(atPath: a[2])!
    let items = try! PropertyListSerialization.propertyList(from: data, format: nil) as! [[String: Data]]
    pb.clearContents()
    let out: [NSPasteboardItem] = items.map { d in
        let it = NSPasteboardItem()
        for (t, v) in d { it.setData(v, forType: NSPasteboard.PasteboardType(t)) }
        return it
    }
    if !out.isEmpty { pb.writeObjects(out) }
    print(out.count)
case "find":
    if let p = find(pid: pid_t(a[2])!, prefix: a[3], label: a[4], role: a.count > 5 ? a[5] : "AXTextField") { print(Int(p.x), Int(p.y)) } else { exit(1) }
case "text": print(pb.string(forType: .string) ?? "", terminator: "")
case "set": pb.clearContents(); pb.setString(a[2], forType: .string)
default: FileHandle.standardError.write("usage: hands move|where|click|save|restore|text|set|find\n".data(using: .utf8)!); exit(2)
}
