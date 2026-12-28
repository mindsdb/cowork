// Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
// Copyright (c) 2026 Freefall contributors.
import AppKit
import Carbon
import ComputerCore

/// Listen-only CGEventTap at session level: Esc twice, takeover while busy,
/// and hold-to-talk when the Carbon hotkey is unavailable. It never changes
/// or blocks an event; our own events carry the COWK tag and are ignored.
final class InputTap {
    var onDecision: ((InputArbiter.Decision) -> Void)?
    var onEscapeKey: (() -> Void)?
    var onTalk: ((TalkTracker.Edge) -> Void)?
    var busy: () -> Bool = { false }
    /// A voice call is live or voice work is pending (main's set_busy `armed`): Esc twice stops it all.
    var armed: () -> Bool = { false }
    /// Set when the tap, not the hotkey, carries hold-to-talk.
    var talk: TalkTracker?
    private var arbiter = InputArbiter()
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    /* Whether Accessibility was granted when the tap was made: one made before
       the grant can look alive and still see nothing. */
    private var createdTrusted = false
    private let start = ProcessInfo.processInfo.systemUptime

    static let modifierMask: UInt64 = CGEventFlags.maskShift.rawValue | CGEventFlags.maskControl.rawValue
        | CGEventFlags.maskAlternate.rawValue | CGEventFlags.maskCommand.rawValue | CGEventFlags.maskSecondaryFn.rawValue

    /// Installed, and the system lets it see input: Esc twice and takeover work.
    var running: Bool {
        guard let tap else { return false }
        return CGEvent.tapIsEnabled(tap: tap) && (CGPreflightListenEventAccess() || AXIsProcessTrusted())
    }

    /// Installs the tap, or does nothing when it runs. Safe to call again and
    /// again: a tap created before Accessibility was granted sees nothing, so
    /// it is dropped and made anew. Main thread only.
    @discardableResult
    func install() -> Bool {
        dispatchPrecondition(condition: .onQueue(.main))
        let trusted = AXIsProcessTrusted()
        // Made before the grant and trusted now: rebuilt once, as a tap made then may never see input.
        if running && (createdTrusted || !trusted) { return true }
        if let old = tap {
            CGEvent.tapEnable(tap: old, enable: false)
            if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
            tap = nil
            source = nil
        }
        let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown,
                                    .leftMouseUp, .mouseMoved, .leftMouseDragged, .rightMouseDragged, .scrollWheel]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        let ref = Unmanaged.passUnretained(self).toOpaque()
        let cb: CGEventTapCallBack = { _, type, event, refcon in
            guard let refcon else { return Unmanaged.passUnretained(event) }
            let me = Unmanaged<InputTap>.fromOpaque(refcon).takeUnretainedValue()
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                if let t = me.tap { CGEvent.tapEnable(tap: t, enable: true) }
            } else {
                me.handle(type, event)
            }
            return Unmanaged.passUnretained(event)
        }
        guard let t = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                        eventsOfInterest: mask, callback: cb, userInfo: ref) else { return false }
        tap = t
        createdTrusted = trusted
        let s = CFMachPortCreateRunLoopSource(nil, t, 0)
        source = s
        CFRunLoopAddSource(CFRunLoopGetMain(), s, .commonModes)
        CGEvent.tapEnable(tap: t, enable: true)
        return running
    }

    private func handle(_ type: CGEventType, _ event: CGEvent) {
        let kind: ObservedInput.Kind
        switch type {
        case .keyDown: kind = .keyDown
        case .keyUp: kind = .keyUp
        case .flagsChanged: kind = .flagsChanged
        case .leftMouseDown, .rightMouseDown, .otherMouseDown: kind = .mouseDown
        case .leftMouseUp, .rightMouseUp, .otherMouseUp: kind = .mouseUp
        case .mouseMoved: kind = .mouseMove
        case .leftMouseDragged, .rightMouseDragged, .otherMouseDragged: kind = .mouseDrag
        case .scrollWheel: kind = .scroll
        default: return
        }
        let userData = event.getIntegerValueField(.eventSourceUserData)
        let code = (kind == .keyDown || kind == .keyUp) ? UInt16(event.getIntegerValueField(.keyboardEventKeycode)) : nil
        let flags = event.flags.rawValue & Self.modifierMask
        let input = ObservedInput(kind: kind, keyCode: code, userData: userData,
                                  time: ProcessInfo.processInfo.systemUptime - start, flags: kind == .flagsChanged ? flags : nil)
        if !input.isOurs {
            if var t = talk {
                var edge: TalkTracker.Edge?
                switch kind {
                case .keyDown: edge = t.keyDown(code: code ?? 0, flags: flags, isRepeat: event.getIntegerValueField(.keyboardEventAutorepeat) != 0)
                case .keyUp: edge = t.keyUp(code: code ?? 0)
                case .flagsChanged: edge = t.flagsChanged(flags)
                default: break
                }
                talk = t
                if let edge { onTalk?(edge) }
            }
            if kind == .keyDown, code == Keys.escapeKeyCode { onEscapeKey?() }
        }
        let d = arbiter.observe(input, busy: busy(), armed: armed())
        if d != .ignore { onDecision?(d) }
    }
}

/// Global hold-to-talk through Carbon: pressed and released, and the key
/// does not reach the app in front. Needs no permission.
final class Hotkey {
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private let down: () -> Void
    private let up: () -> Void
    private(set) var registered = false

    init?(_ shortcut: Shortcut, down: @escaping () -> Void, up: @escaping () -> Void) {
        self.down = down
        self.up = up
        var types = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                     EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        let me = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(GetApplicationEventTarget(), { _, event, data in
            guard let data, let event else { return OSStatus(eventNotHandledErr) }
            let hk = Unmanaged<Hotkey>.fromOpaque(data).takeUnretainedValue()
            if GetEventKind(event) == UInt32(kEventHotKeyPressed) { hk.down() } else { hk.up() }
            return noErr
        }, 2, &types, me, &handler)
        let status = RegisterEventHotKey(UInt32(shortcut.keyCode), shortcut.carbonModifiers,
                                         EventHotKeyID(signature: OSType(0x434F_574B), id: 1), GetApplicationEventTarget(), 0, &ref)
        registered = status == noErr
        if !registered {
            if let handler { RemoveEventHandler(handler) }
            return nil
        }
    }

    deinit {
        if let ref { UnregisterEventHotKey(ref) }
        if let handler { RemoveEventHandler(handler) }
    }
}
