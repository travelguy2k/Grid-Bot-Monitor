package app.gridwatch.monitor;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Bridge between the web app and the Android side (see apps/web/src/platform/native.ts).
 * The web app hands over the key once unlocked, so the background job and widget can read bots
 * while the app is closed, and writes the widget snapshot while it's open.
 */
@CapacitorPlugin(name = "GridWatchNative")
public class GridWatchNativePlugin extends Plugin {

    @PluginMethod
    public void saveCredentials(PluginCall call) {
        String key = call.getString("key");
        String secret = call.getString("secret");
        if (key == null || secret == null || key.isEmpty() || secret.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        try {
            KeyVault.save(getContext(), key, secret);
            RefreshWorker.schedule(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not store the key securely", e);
        }
    }

    @PluginMethod
    public void clearCredentials(PluginCall call) {
        KeyVault.clear(getContext());
        WidgetSnapshot.clear(getContext());
        RefreshWorker.cancel(getContext());
        GridWatchWidget.updateAll(getContext());
        call.resolve();
    }

    /** The key saved in the Android Keystore, so the app opens without asking for it again. */
    @PluginMethod
    public void loadCredentials(PluginCall call) {
        String[] creds = KeyVault.load(getContext());
        JSObject r = new JSObject();
        if (creds != null) {
            r.put("key", creds[0]);
            r.put("secret", creds[1]);
        }
        call.resolve(r);
    }

    @PluginMethod
    public void hasCredentials(PluginCall call) {
        JSObject r = new JSObject();
        r.put("value", KeyVault.has(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void writeSnapshot(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("Missing snapshot");
            return;
        }
        WidgetSnapshot.saveFromApp(getContext(), json);
        GridWatchWidget.updateAll(getContext());
        call.resolve();
    }

    /** Local notification from the app (alerts only; nothing here pauses or resumes). */
    @PluginMethod
    public void showNotification(PluginCall call) {
        String title = call.getString("title");
        String body = call.getString("body", "");
        String tag = call.getString("tag", "gridwatch");
        if (title == null || title.isEmpty()) {
            call.reject("Missing title");
            return;
        }
        Notifier.show(getContext(), title, body, tag);
        call.resolve();
    }

    @PluginMethod
    public void refreshNow(PluginCall call) {
        RefreshWorker.runNow(getContext());
        call.resolve();
    }
}
