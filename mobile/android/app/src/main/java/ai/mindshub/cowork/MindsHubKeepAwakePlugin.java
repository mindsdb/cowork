package ai.mindshub.cowork;

import android.app.Activity;
import android.view.WindowManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * {@code window.Capacitor.Plugins.MindsHubKeepAwake} (ENG-5274).
 *
 * <p>{@code keepAwake()} stops the phone from locking itself, and {@code allowSleep()} lets it
 * again. The web app holds the screen on through a voice call: a phone that locks mid-sentence
 * suspends the webview and the microphone with it.
 *
 * <p>{@code FLAG_KEEP_SCREEN_ON} belongs to the activity's window, so it only applies while the
 * app is in front and lapses by itself when the person leaves it.
 */
@CapacitorPlugin(name = "MindsHubKeepAwake")
public class MindsHubKeepAwakePlugin extends Plugin {

    @PluginMethod
    public void keepAwake(PluginCall call) {
        setKeepScreenOn(true);
        call.resolve();
    }

    @PluginMethod
    public void allowSleep(PluginCall call) {
        setKeepScreenOn(false);
        call.resolve();
    }

    private void setKeepScreenOn(boolean on) {
        Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (on) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }
}
