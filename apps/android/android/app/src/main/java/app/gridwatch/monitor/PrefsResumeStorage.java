package app.gridwatch.monitor;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * SharedPreferences-backed storage for ResumePlanStore.
 * Uses commit() (never apply()) so claim and finish state is durable before returning.
 */
public final class PrefsResumeStorage implements ResumePlanStore.Storage {

    private static final String PREFS = "gridwatch_resume_plans";
    private static final String KEY_STATE = "state";

    private final SharedPreferences prefs;

    public PrefsResumeStorage(Context ctx) {
        this.prefs = ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static ResumePlanStore openStore(Context ctx) {
        return new ResumePlanStore(new PrefsResumeStorage(ctx));
    }

    @Override
    public String get() {
        return prefs.getString(KEY_STATE, null);
    }

    @Override
    public boolean put(String value) {
        return prefs.edit().putString(KEY_STATE, value).commit();
    }
}
