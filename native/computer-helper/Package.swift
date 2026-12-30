// swift-tools-version: 5.9
// CoworkComputerHelper: the macOS helper behind "Talk to your Mac" (ENG-5748).
// Electron main spawns it and speaks newline-delimited JSON over stdin/stdout.
// Builds with Command Line Tools only:
//   swift build && swift test
// scripts/build-computer-helper.sh makes the universal release binary the app ships.
import Foundation
import PackageDescription

// With Command Line Tools only, swift-testing's Testing.framework lives outside
// the default search path. Add it only when xcode-select points at Command Line
// Tools and the framework is there (no-op under full Xcode). Adapted from
// Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
let cltFrameworks = "/Library/Developer/CommandLineTools/Library/Developer/Frameworks"
func selectedDeveloperDir() -> String? {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
    task.arguments = ["-p"]
    let pipe = Pipe()
    task.standardOutput = pipe
    task.standardError = FileHandle.nullDevice
    do { try task.run() } catch { return nil }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    guard task.terminationStatus == 0, let path = String(data: data, encoding: .utf8) else { return nil }
    return URL(fileURLWithPath: path.trimmingCharacters(in: .whitespacesAndNewlines)).resolvingSymlinksInPath().path
}
let cltDeveloperDir = URL(fileURLWithPath: "/Library/Developer/CommandLineTools").resolvingSymlinksInPath().path
let hasCLTTesting = selectedDeveloperDir() == cltDeveloperDir
    && FileManager.default.fileExists(atPath: cltFrameworks + "/Testing.framework")
let testSwift: [SwiftSetting] = hasCLTTesting
    ? [.unsafeFlags(["-F", cltFrameworks, "-Xfrontend", "-disable-cross-import-overlays"])] : []
let testLink: [LinkerSetting] = hasCLTTesting
    ? [.unsafeFlags(["-F", cltFrameworks, "-Xlinker", "-rpath", "-Xlinker", cltFrameworks])] : []

let package = Package(
    name: "CoworkComputerHelper",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "CoworkComputerHelper", targets: ["CoworkComputerHelper"]),
    ],
    targets: [
        // Pure Foundation: mapping, event planning, element ordering, the
        // stale check, chord refusal, the input arbiter, the frame gate.
        .target(name: "ComputerCore"),
        // macOS frameworks: capture, accessibility, event posting, the tap.
        .executableTarget(
            name: "CoworkComputerHelper",
            dependencies: ["ComputerCore"],
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("AppKit"),
                .linkedFramework("Carbon"),
                .linkedFramework("CoreImage"),
                .linkedFramework("CoreMedia"),
            ]
        ),
        .testTarget(name: "ComputerCoreTests", dependencies: ["ComputerCore"], swiftSettings: testSwift, linkerSettings: testLink),
    ]
)
