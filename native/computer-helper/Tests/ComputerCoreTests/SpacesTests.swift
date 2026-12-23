import CoreGraphics
import Testing
@testable import ComputerCore

// CGSCopyManagedDisplaySpaces as two displays answer it: three desktops and a
// full-screen app on the first, one desktop on the second.
private let managed: [[String: Any]] = [
    ["Display Identifier": "Main", "Current Space": ["id64": 3, "type": 0],
     "Spaces": [["id64": 1, "type": 0], ["id64": 3, "type": 0], ["id64": 9, "type": 4], ["ManagedSpaceID": 12, "type": 0]]],
    ["Display Identifier": "B", "Current Space": ["id64": 20], "Spaces": [["id64": 20, "type": 0], ["bad": true]]],
]

@Test func theSpaceMapNumbersEveryDesktopAcrossDisplays() {
    let map = SpaceMap.parse(managed, active: 3)
    #expect(map.desktops.map(\.id) == [1, 3, 9, 12, 20])
    #expect(map.desktops.map(\.number) == [1, 2, 3, 4, 5])
    // ctrl+N's "Desktop N" skips the full-screen app's Space; each display counts from 1.
    #expect(map.desktops.map(\.index) == [1, 2, 0, 3, 1])
    #expect(map.desktops.map(\.display) == [0, 0, 0, 0, 1])
    #expect(map.desktop(id: 9)?.fullScreen == true)
    #expect(map.desktops.filter(\.shown).map(\.id) == [3, 20])
    #expect(map.current?.number == 2)
}

@Test func theCurrentDesktopFallsBackToTheShownOne() {
    #expect(SpaceMap.parse(managed, active: 0).current?.id == 3)
    #expect(SpaceMap.parse([], active: 5).current == nil)
}

@Test func ctrlArrowStepsStayOnOneDisplay() {
    let map = SpaceMap.parse(managed, active: 3)
    #expect(map.steps(from: 3, to: 12) == 2)
    #expect(map.steps(from: 3, to: 1) == -1)
    #expect(map.steps(from: 3, to: 20) == nil)
    #expect(map.neighbour(1)?.id == 9)
    #expect(map.neighbour(-1)?.id == 1)
    #expect(SpaceMap.parse(managed, active: 12).neighbour(1) == nil)
    // "My other desktop": the next one, else the one before.
    #expect(map.other?.id == 9)
    #expect(SpaceMap.parse(managed, active: 12).other?.id == 9)
}

@Test func aWindowsDesktopIsTheCurrentOneWhenItIsOnSeveral() {
    let map = SpaceMap.parse(managed, active: 3)
    #expect(map.desktop(of: [1, 3])?.id == 3)
    #expect(map.desktop(of: [12])?.number == 4)
    #expect(map.desktop(of: []) == nil)
}

@Test func everyWindowListsOffScreenOnesWithTheirNumber() {
    let info: [[String: Any]] = [
        ["kCGWindowLayer": 0, "kCGWindowNumber": 41, "kCGWindowOwnerPID": 662, "kCGWindowOwnerName": "Terminal",
         "kCGWindowName": "build", "kCGWindowIsOnscreen": true, "kCGWindowBounds": ["X": 0.0, "Y": 25.0, "Width": 800.0, "Height": 600.0]],
        ["kCGWindowLayer": 0, "kCGWindowNumber": 42, "kCGWindowOwnerPID": 662, "kCGWindowOwnerName": "Terminal",
         "kCGWindowName": "server", "kCGWindowBounds": ["X": 0.0, "Y": 25.0, "Width": 800.0, "Height": 600.0]],
        // The menu bar's layer, a tiny window, one with no number: left out.
        ["kCGWindowLayer": 25, "kCGWindowNumber": 43, "kCGWindowOwnerPID": 1, "kCGWindowBounds": ["X": 0.0, "Y": 0.0, "Width": 900.0, "Height": 900.0]],
        ["kCGWindowLayer": 0, "kCGWindowNumber": 44, "kCGWindowOwnerPID": 2, "kCGWindowBounds": ["X": 0.0, "Y": 0.0, "Width": 10.0, "Height": 900.0]],
        ["kCGWindowLayer": 0, "kCGWindowOwnerPID": 3, "kCGWindowBounds": ["X": 0.0, "Y": 0.0, "Width": 900.0, "Height": 900.0]],
    ]
    let all = WindowStack.everyWindow(info)
    #expect(all.map(\.id) == [41, 42])
    #expect(all.map(\.onScreen) == [true, false])
    #expect(all[1].title == "server" && all[1].app == "Terminal")
}

@Test func spaceShortcutsAreOnAsMacOSShipsThem() {
    #expect(SpaceKeys.enabled(SpaceKeys.right, in: nil))
    #expect(SpaceKeys.enabled(SpaceKeys.left, in: [:]))
    #expect(SpaceKeys.enabled(SpaceKeys.left, in: ["79": ["enabled": false]]) == false)
    #expect(SpaceKeys.desktop(2) == 119)
    #expect(SpaceKeys.desktop(10) == nil)
    #expect(SpaceKeys.enabled(119, in: nil) == false)
    #expect(SpaceKeys.enabled(119, in: ["119": ["enabled": true]]))
}

@Test func spaceShortcutsAreSentAsTheyAreBound() {
    // As macOS ships them: the arrows carry fn as well as ctrl.
    #expect(SpaceKeys.binding(SpaceKeys.left, in: nil)! == (123, 0x840000))
    #expect(SpaceKeys.binding(SpaceKeys.right, in: ["81": ["enabled": true]])! == (124, 0x840000))
    #expect(SpaceKeys.binding(119, in: nil)! == (19, 0x40000))
    // Rebound in Keyboard Shortcuts: the entry's own key and modifiers.
    #expect(SpaceKeys.binding(81, in: ["81": ["enabled": true, "value": ["parameters": [65535, 2, 1_179_648]]]])! == (2, 1_179_648))
    #expect(SpaceKeys.binding(5, in: nil) == nil)
}

@Test func aWindowIsCarriedWithCtrlNWhenItIsOnElseCtrlArrowSteps() {
    let map = SpaceMap.parse(managed, active: 3)
    let fourth = map.desktop(id: 12)!
    // macOS as it ships: "Switch to Desktop N" off, ctrl+arrow on: two steps right.
    #expect(SpaceCarry.shortcuts(to: fourth, in: map, hotkeys: nil) == [SpaceKeys.right, SpaceKeys.right])
    #expect(SpaceCarry.shortcuts(to: map.desktop(id: 1)!, in: map, hotkeys: nil) == [SpaceKeys.left])
    // Desktop 3 (index) switched on: one press.
    let on: [String: Any] = [String(SpaceKeys.desktop(3)!): ["enabled": true]]
    #expect(SpaceCarry.shortcuts(to: fourth, in: map, hotkeys: on) == [SpaceKeys.desktop(3)!])
    // No shortcut on, another display, a full-screen app's Space: no way there; here already: nothing to press.
    let off: [String: Any] = ["79": ["enabled": false], "81": ["enabled": false]]
    #expect(SpaceCarry.shortcuts(to: fourth, in: map, hotkeys: off) == nil)
    #expect(SpaceCarry.shortcuts(to: map.desktop(id: 20)!, in: map, hotkeys: nil) == nil)
    #expect(SpaceCarry.shortcuts(to: map.desktop(id: 9)!, in: map, hotkeys: nil) == nil)
    #expect(SpaceCarry.shortcuts(to: map.desktop(id: 3)!, in: map, hotkeys: nil) == [])
}

@Test func aWindowIsHeldByItsTitleBarClearOfTheButtons() {
    let points = SpaceCarry.grabPoints(CGRect(x: 100, y: 50, width: 800, height: 600))
    #expect(points.count == 5)
    #expect(points.allSatisfy { $0.y == 62 && $0.x >= 190 && $0.x <= 860 })
    #expect(points.first?.x == 525)
    #expect(SpaceCarry.grabPoints(CGRect(x: 0, y: 0, width: 100, height: 30)).isEmpty)
    #expect(SpaceCarry.holds(role: "AXWindow"))
    #expect(!SpaceCarry.holds(role: "AXRadioButton"))
    #expect(!SpaceCarry.holds(role: "AXButton"))
    #expect(!SpaceCarry.holds(role: "AXTextField"))
}

// The go-to planner (the owner's 17:18 call: Chrome on another desktop, activation left it there).
@Test func theGoToPlannerPrefersDesktopNThenArrowsAndSaysWhyItCant() {
    let map = SpaceMap.parse(managed, active: 3)
    let desk4 = map.desktop(id: 12)!
    let full = map.desktop(id: 9)!
    let otherDisplay = map.desktop(id: 20)!
    let ctrl3: [String: Any] = [String(SpaceKeys.desktop(3)!): ["enabled": true]]
    // ctrl+3 when "Switch to Desktop 3" is on.
    #expect(SpaceRoute.plan(to: desk4, in: map, hotkeys: ctrl3, switchOnActivate: true) == SpaceRoute(activate: true, keys: [SpaceKeys.desktop(3)!], reason: nil))
    // Off (as macOS ships): ctrl+right twice, from position 1 to 3.
    #expect(SpaceRoute.plan(to: desk4, in: map, hotkeys: nil, switchOnActivate: false) == SpaceRoute(activate: false, keys: [SpaceKeys.right, SpaceKeys.right], reason: nil))
    // To the left: one step.
    #expect(SpaceRoute.plan(to: map.desktop(id: 1)!, in: map, hotkeys: nil, switchOnActivate: true).keys == [SpaceKeys.left])
    // A full-screen app's Space has no Desktop N: arrows, even with ctrl+N on.
    #expect(SpaceRoute.plan(to: full, in: map, hotkeys: ctrl3, switchOnActivate: true).keys == [SpaceKeys.right])
    // The arrows turned off and no ctrl+N: no keys get there, and the reason is said.
    let off: [String: Any] = [String(SpaceKeys.left): ["enabled": false], String(SpaceKeys.right): ["enabled": false]]
    #expect(SpaceRoute.plan(to: desk4, in: map, hotkeys: off, switchOnActivate: true) == SpaceRoute(activate: true, keys: nil, reason: "desktop_keys_off"))
    // Another display: activation only; with it off, no way.
    #expect(SpaceRoute.plan(to: otherDisplay, in: map, hotkeys: nil, switchOnActivate: true) == SpaceRoute(activate: true, keys: nil, reason: nil))
    #expect(SpaceRoute.plan(to: otherDisplay, in: map, hotkeys: nil, switchOnActivate: false).reason == "other_display")
    // Here already: nothing to press.
    #expect(SpaceRoute.plan(to: map.desktop(id: 3)!, in: map, hotkeys: nil, switchOnActivate: true) == SpaceRoute(activate: false, keys: [], reason: nil))
}

@Test func switchingOnActivationIsOnUnlessTurnedOff() {
    #expect(SpaceRoute.switchesOnActivate(nil))
    #expect(!SpaceRoute.switchesOnActivate(["AppleSpacesSwitchOnActivate": false]))
    #expect(!SpaceRoute.switchesOnActivate(["AppleSpacesSwitchOnActivate": 0]))
}

@Test func aGoToIsUpOnlyOnItsDesktopWithTheAppAndWindowInFront() {
    #expect(GoToCheck.failed(onSpace: false, frontIsApp: true, focusedIsWindow: true) == "not_on_its_desktop")
    #expect(GoToCheck.failed(onSpace: true, frontIsApp: false, focusedIsWindow: true) == "app_not_in_front")
    #expect(GoToCheck.failed(onSpace: true, frontIsApp: true, focusedIsWindow: false) == "window_not_focused")
    // A window Accessibility can't number (an Incognito window): the app in front on its desktop is enough.
    #expect(GoToCheck.failed(onSpace: true, frontIsApp: true, focusedIsWindow: nil) == nil)
}

@Test func aGoToCheckStaysNearOneAndAHalfSecondsForBothTries() {
    // The owner's 04:35 call: 5 s per go-to on a window that never came up.
    #expect(GoToCheck.tryBudget * 2 <= 1.5)
}

@Test func aRaisedWindowIsToldByItsNumberElseItsTitleElseItsFrame() {
    let b = CGRect(x: 10, y: 20, width: 800, height: 600)
    #expect(WindowIdentity.same(focusedNumber: 7, targetNumber: 7, focusedTitle: "Other", targetTitle: "Docs", focusedFrame: nil, targetFrame: b) == true)
    #expect(WindowIdentity.same(focusedNumber: 8, targetNumber: 7, focusedTitle: "Docs", targetTitle: "Docs", focusedFrame: b, targetFrame: b) == false)
    // The same browser's other window in front (no number): its title tells the raise didn't happen.
    #expect(WindowIdentity.same(focusedNumber: nil, targetNumber: 7, focusedTitle: "Chat – Example", targetTitle: "Docs", focusedFrame: nil, targetFrame: b) == false)
    #expect(WindowIdentity.same(focusedNumber: nil, targetNumber: 7, focusedTitle: "", targetTitle: "Docs", focusedFrame: b, targetFrame: b) == true)
    #expect(WindowIdentity.same(focusedNumber: nil, targetNumber: 7, focusedTitle: "Docs - Example Browser", targetTitle: "Docs", focusedFrame: nil, targetFrame: b) == true)
    #expect(WindowIdentity.same(focusedNumber: nil, targetNumber: 7, focusedTitle: nil, targetTitle: "", focusedFrame: nil, targetFrame: b) == nil)
}

@Test func aHeldWindowPassesOverAFullScreenSpace() {
    // Desktop 2 (id 3) to desktop 4 (id 12), past a full-screen app's Space (id 9): one press lands on 12.
    let map = SpaceMap.parse(managed, active: 3)
    #expect(SpaceCarry.heldPath(to: map.desktop(id: 12)!, in: map).map(\.id) == [12])
    #expect(SpaceCarry.heldPath(to: map.desktop(id: 1)!, in: map).map(\.id) == [1])
    let fromFirst = SpaceMap.parse(managed, active: 1)
    #expect(SpaceCarry.heldPath(to: fromFirst.desktop(id: 12)!, in: fromFirst).map(\.id) == [3, 12])
    #expect(SpaceCarry.heldPath(to: map.desktop(id: 3)!, in: map).isEmpty)
}
