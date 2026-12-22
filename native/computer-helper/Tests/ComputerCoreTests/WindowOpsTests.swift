import CoreGraphics
import Testing
@testable import ComputerCore

private let visible = CGRect(x: 0, y: 25, width: 1512, height: 920)
private let current = CGRect(x: 100, y: 100, width: 800, height: 600)

@Test func windowStepsMakeTheFrameAsked() {
    #expect(WindowOp.move.frame(current: current, visible: visible, x: 10, y: 40, width: nil, height: nil, side: nil) == CGRect(x: 10, y: 40, width: 800, height: 600))
    #expect(WindowOp.resize.frame(current: current, visible: visible, x: nil, y: nil, width: 640, height: 480, side: nil) == CGRect(x: 100, y: 100, width: 640, height: 480))
    #expect(WindowOp.maximize.frame(current: current, visible: visible, x: nil, y: nil, width: nil, height: nil, side: nil) == visible)
    #expect(WindowOp.tile.frame(current: current, visible: visible, x: nil, y: nil, width: nil, height: nil, side: "left") == CGRect(x: 0, y: 25, width: 756, height: 920))
    #expect(WindowOp.tile.frame(current: current, visible: visible, x: nil, y: nil, width: nil, height: nil, side: "bottom_right") == CGRect(x: 756, y: 485, width: 756, height: 460))
}

@Test func aWindowIsCentredOrSizedAboutItsCentreAndStaysOnItsDisplay() {
    let tile = { (side: String) in WindowOp.tile.frame(current: current, visible: visible, x: nil, y: nil, width: nil, height: nil, side: side) }
    #expect(tile("center") == CGRect(x: 356, y: 185, width: 800, height: 600))
    #expect(tile("bigger") == CGRect(x: 0, y: 25, width: 1000, height: 750))
    #expect(tile("smaller") == CGRect(x: 180, y: 160, width: 640, height: 480))
    let huge = WindowOp.tile.frame(current: CGRect(x: 0, y: 25, width: 1500, height: 900), visible: visible, x: nil, y: nil, width: nil, height: nil, side: "bigger")
    #expect(huge == visible)
}

@Test func windowStepsRefuseABadAskAndKeepSizesSane() {
    #expect(WindowOp.move.frame(current: current, visible: visible, x: nil, y: 1, width: nil, height: nil, side: nil) == nil)
    #expect(WindowOp.tile.frame(current: current, visible: visible, x: nil, y: nil, width: nil, height: nil, side: "middle") == nil)
    #expect(WindowOp.close.frame(current: current, visible: visible, x: nil, y: nil, width: nil, height: nil, side: nil) == nil)
    #expect(WindowOp.resize.frame(current: current, visible: visible, x: nil, y: nil, width: 5, height: 99_999, side: nil)?.size == CGSize(width: 120, height: 920))
}

@Test func aMenuPathIsMatchedLevelByLevel() {
    let menus: [[String]] = [["Apple", "TextEdit", "File", "Format"], ["Font", "Text"], ["Show Fonts", "Bold", "Italic…"]]
    let titles = { (level: Int, _: [Int]) in menus[level] }
    #expect(menuPathIndexes(["format", "Font", "bold"], titles: titles) == [3, 0, 1])
    #expect(menuPathIndexes(["Format", "Font", "Italic"], titles: titles) == [3, 0, 2])
    #expect(menuPathIndexes(["Format", "Nope"], titles: titles) == nil)
    #expect(menuPathIndexes([], titles: titles) == nil)
}

@Test func aFrameIsSettledOnlyWhenTheWindowTookIt() {
    let want = CGRect(x: 0, y: 25, width: 756, height: 860)
    #expect(WindowOp.settled(want: want, got: CGRect(x: 2, y: 25, width: 750, height: 860)))
    #expect(!WindowOp.settled(want: want, got: CGRect(x: 0, y: 136, width: 1100, height: 760)))
}
