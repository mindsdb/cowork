import Capacitor
import UIKit

/// `window.Capacitor.Plugins.MindsHubKeepAwake` (ENG-5274).
///
/// `keepAwake()` stops the phone from locking itself, and `allowSleep()` lets it
/// again. The web app holds the screen on through a voice call: a phone that
/// locks mid-sentence suspends the webview and the microphone with it.
///
/// The idle timer is also given back whenever the app leaves the foreground,
/// so a call the web app never got to end can't keep the screen on for good.
@objc(MindsHubKeepAwakePlugin)
public class MindsHubKeepAwakePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MindsHubKeepAwakePlugin"
    public let jsName = "MindsHubKeepAwake"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "keepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "allowSleep", returnType: CAPPluginReturnPromise)
    ]

    /// Whether the web app wants the screen on, so it comes back on return.
    private var wanted = false

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(didEnterBackground),
                           name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(willEnterForeground),
                           name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc func keepAwake(_ call: CAPPluginCall) {
        wanted = true
        setIdleTimerDisabled(true)
        call.resolve()
    }

    @objc func allowSleep(_ call: CAPPluginCall) {
        wanted = false
        setIdleTimerDisabled(false)
        call.resolve()
    }

    @objc private func didEnterBackground() {
        setIdleTimerDisabled(false)
    }

    @objc private func willEnterForeground() {
        if wanted { setIdleTimerDisabled(true) }
    }

    private func setIdleTimerDisabled(_ disabled: Bool) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = disabled
        }
    }
}
