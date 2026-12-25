package app.gridwatch.monitor;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;

/**
 * Bridge between the web app and the Android side (see apps/web/src/platform/native.ts).
 * Handles secure key storage, widget snapshots, notifications, battery status, and coordination
 * with the background resume watcher service.
 */
@CapacitorPlugin(
    name = "GridWatchNative",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") }
)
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
        PrefsResumeStorage.openStore(getContext()).clear();
        ResumeWatchService.stopIfRunning(getContext());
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

    /**
     * Fingerprint, face or the phone's screen lock before pause / resume. Resolves
     * {result: "ok" | "cancel" | "unavailable"}; the app falls back to the passphrase.
     */
    @PluginMethod
    public void confirmIdentity(PluginCall call) {
        String reason = call.getString("reason", "Confirm it's you");
        int auth = BiometricManager.Authenticators.BIOMETRIC_WEAK
            | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        if (BiometricManager.from(getContext()).canAuthenticate(auth) != BiometricManager.BIOMETRIC_SUCCESS
            || !(getActivity() instanceof FragmentActivity)) {
            resolveIdentity(call, "unavailable");
            return;
        }
        FragmentActivity act = (FragmentActivity) getActivity();
        act.runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(act, ContextCompat.getMainExecutor(act),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        resolveIdentity(call, "ok");
                    }

                    @Override
                    public void onAuthenticationError(int code, CharSequence msg) {
                        resolveIdentity(call, "cancel");
                    }
                });
            BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle("GridPilot")
                .setSubtitle(reason)
                .setAllowedAuthenticators(auth)
                .build();
            prompt.authenticate(info);
        });
    }

    private static void resolveIdentity(PluginCall call, String result) {
        JSObject r = new JSObject();
        r.put("result", result);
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

    /** The widget snapshot, so the app can pick up the background job's start-of-day figures. */
    @PluginMethod
    public void readSnapshot(PluginCall call) {
        WidgetSnapshot snap = WidgetSnapshot.load(getContext());
        JSObject r = new JSObject();
        r.put("json", snap.toJson());
        r.put("today", WidgetSnapshot.localDate(System.currentTimeMillis()));
        call.resolve(r);
    }

    /** Local notification from the app (alerts only). */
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
    public void appVersion(PluginCall call) {
        JSObject r = new JSObject();
        try {
            r.put("version", getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0).versionName);
        } catch (Exception e) {
            r.put("version", "");
        }
        call.resolve(r);
    }

    @PluginMethod
    public void refreshNow(PluginCall call) {
        RefreshWorker.runNow(getContext());
        call.resolve();
    }

    /** "granted", "prompt" (Android can still ask) or "denied" (turned off in the phone's settings). */
    private String notificationState() {
        if (Notifier.allowed(getContext())) return "granted";
        boolean permMissing = Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED;
        if (permMissing && getActivity() != null
            && (!getActivity().getSharedPreferences("gridwatch_perm", 0).getBoolean("asked", false)
                || getActivity().shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) {
            return "prompt";
        }
        return "denied";
    }

    private void resolveNotificationState(PluginCall call) {
        JSObject r = new JSObject();
        r.put("state", notificationState());
        call.resolve(r);
    }

    @PluginMethod
    public void notificationStatus(PluginCall call) {
        resolveNotificationState(call);
    }

    /** Asks Android for permission to notify, if it still can; otherwise just reports the state. */
    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (!"prompt".equals(notificationState())) {
            resolveNotificationState(call);
            return;
        }
        getActivity().getSharedPreferences("gridwatch_perm", 0).edit().putBoolean("asked", true).apply();
        requestPermissionForAlias("notifications", call, "notificationsAnswered");
    }

    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        Notifier.ensureChannel(getContext());
        resolveNotificationState(call);
    }

    /** Opens GridWatch's notification settings so the user can turn them on. */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** Replaces the full set of device-watched resume plans and starts, wakes, or stops the watcher service. */
    @PluginMethod
    public void syncResumePlans(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("Missing plans JSON");
            return;
        }
        try {
            ResumePlanStore store = PrefsResumeStorage.openStore(getContext());
            if (!store.replacePlans(json)) {
                call.reject("Could not persist resume plans");
                return;
            }
            if (store.hasActivePlans()) {
                ResumeWatchService.ensureRunning(getContext());
            } else {
                ResumeWatchService.stopIfRunning(getContext());
            }
            call.resolve();
        } catch (IllegalArgumentException e) {
            call.reject("Invalid plans JSON", e);
        } catch (Exception e) {
            call.reject("Could not sync resume plans", e);
        }
    }

    /** Returns {json} with {plans:[...], outcomes:[...], serviceRunning} for the web engine. */
    @PluginMethod
    public void readResumeState(PluginCall call) {
        ResumePlanStore store = PrefsResumeStorage.openStore(getContext());
        JSObject r = new JSObject();
        r.put("json", store.readStateJson(ResumeWatchService.isRunning()));
        call.resolve(r);
    }

    /** Drops acknowledged background resume outcomes from the native store. */
    @PluginMethod
    public void ackResumeOutcomes(PluginCall call) {
        JSArray arr = call.getArray("ids");
        List<String> ids = new ArrayList<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, "");
                if (!id.isEmpty()) ids.add(id);
            }
        }
        ResumePlanStore store = PrefsResumeStorage.openStore(getContext());
        if (!store.ackOutcomes(ids)) {
            call.reject("Could not acknowledge resume outcomes");
            return;
        }
        call.resolve();
    }

    /** Atomically claims a plan for web-side resume execution; resolves {granted, status}. */
    @PluginMethod
    public void claimResume(PluginCall call) {
        String planId = call.getString("planId");
        if (planId == null || planId.isEmpty()) {
            call.reject("Missing planId");
            return;
        }
        ResumePlanStore store = PrefsResumeStorage.openStore(getContext());
        String status = store.claimDetailed(planId, "app");
        JSObject r = new JSObject();
        r.put("granted", ResumePlanStore.CLAIM_GRANTED.equals(status));
        r.put("status", status);
        call.resolve(r);
    }

    /** Completes a web-side resume claim and updates or stops the background watcher service. */
    @PluginMethod
    public void finishResumeClaim(PluginCall call) {
        String planId = call.getString("planId");
        if (planId == null || planId.isEmpty()) {
            call.reject("Missing planId");
            return;
        }
        boolean ok = Boolean.TRUE.equals(call.getBoolean("ok", false));
        String message = call.getString("message", "");
        ResumePlanStore store = PrefsResumeStorage.openStore(getContext());
        store.finishClaim(planId, ok, message);
        if (store.hasActivePlans()) {
            ResumeWatchService.wakeIfRunning();
        } else {
            ResumeWatchService.stopIfRunning(getContext());
        }
        call.resolve();
    }

    /** Reports whether Android battery optimization is set to Unrestricted for this app. */
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        boolean unrestricted = pm != null
            && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        JSObject r = new JSObject();
        r.put("unrestricted", unrestricted);
        call.resolve(r);
    }

    /** Opens this app's system details page so the user can set Battery > Unrestricted. */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
            .setData(Uri.fromParts("package", getContext().getPackageName(), null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
