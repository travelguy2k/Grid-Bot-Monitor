package app.gridwatch.monitor;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Stoch RSI overbought / oversold alerts while the app is closed. Mirrors
 * packages/core/src/alerts/stochAlert.ts: closed candles only, an alert fires when %K enters a zone,
 * and the first reading only sets the baseline. Alerts only: this never pauses or resumes a bot.
 */
public final class StochAlertWatcher {

    private static final String PREFS = "gridwatch_stoch_alert";
    /** The app writes the snapshot every minute while open and alerts by itself then. */
    static final long APP_ACTIVE_MS = 3 * 60_000L;

    static final String[] TFS = {"5m", "15m", "1h"};

    /** Rule from the snapshot the app wrote (see engine.maybeWriteWidget). */
    public static final class Rule {
        public boolean enabled;
        public final List<String> timeframes = new ArrayList<>();
        public double overbought = 80;
        public double oversold = 20;
        public boolean requireAll;
        public int rsiLength = 14;
        public int stochLength = 14;
        public int kSmoothing = 3;

        static Rule parse(JSONObject j) {
            Rule r = new Rule();
            if (j == null) return r;
            r.enabled = j.optBoolean("enabled", false);
            JSONArray tfs = j.optJSONArray("timeframes");
            if (tfs != null) {
                for (int i = 0; i < tfs.length(); i++) {
                    String tf = tfs.optString(i);
                    if (intervalMs(tf) > 0 && !r.timeframes.contains(tf)) r.timeframes.add(tf);
                }
            }
            r.overbought = j.optDouble("overbought", 80);
            r.oversold = j.optDouble("oversold", 20);
            r.requireAll = j.optBoolean("requireAll", false);
            r.rsiLength = Math.max(2, j.optInt("rsiLength", 14));
            r.stochLength = Math.max(2, j.optInt("stochLength", 14));
            r.kSmoothing = Math.max(1, j.optInt("kSmoothing", 3));
            return r;
        }
    }

    /** One symbol's state: last zone and candle per timeframe, and the shared zone for requireAll. */
    static final class State {
        final Map<String, String> zone = new LinkedHashMap<>();
        final Map<String, Long> openTime = new LinkedHashMap<>();
        String aligned;

        static State parse(String json) {
            State s = new State();
            if (json == null) return s;
            try {
                JSONObject j = new JSONObject(json);
                JSONObject z = j.optJSONObject("zones");
                if (z != null) {
                    for (String tf : TFS) {
                        JSONObject e = z.optJSONObject(tf);
                        if (e == null) continue;
                        s.zone.put(tf, e.optString("zone"));
                        s.openTime.put(tf, e.optLong("openTime"));
                    }
                }
                String a = j.optString("aligned", "");
                s.aligned = a.isEmpty() ? null : a;
            } catch (JSONException ignored) {
                // Start over with an empty baseline.
            }
            return s;
        }

        String toJson() {
            try {
                JSONObject j = new JSONObject();
                JSONObject z = new JSONObject();
                for (Map.Entry<String, String> e : zone.entrySet()) {
                    JSONObject o = new JSONObject();
                    o.put("zone", e.getValue());
                    o.put("openTime", openTime.get(e.getKey()));
                    z.put(e.getKey(), o);
                }
                j.put("zones", z);
                j.put("aligned", aligned == null ? "" : aligned);
                return j.toString();
            } catch (JSONException e) {
                return "{}";
            }
        }
    }

    static final class Event {
        final String zone;
        final List<String> timeframes = new ArrayList<>();
        final Map<String, Double> values = new LinkedHashMap<>();
        Event(String zone) {
            this.zone = zone;
        }
    }

    static long intervalMs(String tf) {
        switch (tf) {
            case "5m": return 5 * 60_000L;
            case "15m": return 15 * 60_000L;
            case "1h": return 60 * 60_000L;
            default: return 0;
        }
    }

    static String pionexInterval(String tf) {
        switch (tf) {
            case "5m": return "5M";
            case "15m": return "15M";
            default: return "60M";
        }
    }

    static String zoneOf(double k, Rule r) {
        return k >= r.overbought ? "ob" : k <= r.oversold ? "os" : "mid";
    }

    /** readings: timeframe → {k, openTime} of the last closed candle (missing = no reading). */
    static List<Event> check(Rule rule, Map<String, double[]> readings, State state) {
        List<Event> events = new ArrayList<>();
        if (!rule.enabled || rule.timeframes.isEmpty()) return events;
        boolean hadBaseline = !state.zone.isEmpty();
        List<String[]> entered = new ArrayList<>();
        for (String tf : rule.timeframes) {
            double[] r = readings.get(tf);
            if (r == null || Double.isNaN(r[0])) continue;
            long ot = (long) r[1];
            String prev = state.zone.get(tf);
            Long prevOt = state.openTime.get(tf);
            if (prev != null && prevOt != null && ot <= prevOt) continue;
            String zone = zoneOf(r[0], rule);
            if (prev != null && !prev.equals(zone) && !"mid".equals(zone)) entered.add(new String[] {tf, zone});
            state.zone.put(tf, zone);
            state.openTime.put(tf, ot);
        }
        if (rule.requireAll) {
            boolean allOb = true;
            boolean allOs = true;
            for (String tf : rule.timeframes) {
                String z = state.zone.get(tf);
                allOb &= "ob".equals(z);
                allOs &= "os".equals(z);
            }
            String z = allOb ? "ob" : allOs ? "os" : null;
            if (z != null && !z.equals(state.aligned) && hadBaseline) {
                Event e = new Event(z);
                for (String tf : rule.timeframes) {
                    e.timeframes.add(tf);
                    double[] r = readings.get(tf);
                    if (r != null) e.values.put(tf, r[0]);
                }
                events.add(e);
            }
            state.aligned = z;
        } else {
            for (String zone : new String[] {"ob", "os"}) {
                Event e = new Event(zone);
                for (String[] hit : entered) {
                    if (!hit[1].equals(zone)) continue;
                    e.timeframes.add(hit[0]);
                    e.values.put(hit[0], readings.get(hit[0])[0]);
                }
                if (!e.timeframes.isEmpty()) events.add(e);
            }
        }
        return events;
    }

    /** Same wording as describeStochAlert in the app. */
    static String[] describe(String shortName, Event e) {
        String what = "ob".equals(e.zone) ? "overbought" : "oversold";
        StringBuilder vals = new StringBuilder();
        for (String tf : e.timeframes) {
            if (vals.length() > 0) vals.append(" · ");
            Double v = e.values.get(tf);
            vals.append(tf).append(' ').append(String.format(Locale.US, "%d", Math.round(v == null ? 0 : v)));
        }
        String title = shortName + " Stoch RSI " + what + " (" + String.join("/", e.timeframes) + ")";
        String body = vals + ". GridWatch doesn't act on this; pause or resume in Pionex if you want to.";
        return new String[] {title, body};
    }

    /**
     * Called by the background job after it refreshes bots. Read-only market data (klines), then a
     * local notification. Keeps the baseline current even while the app is open, but only notifies
     * when the app hasn't written the snapshot recently (the app alerts by itself while it's open).
     */
    static void run(Context ctx, WidgetSnapshot snap, PionexReadClient client) {
        Rule rule = Rule.parse(snap.stochAlert);
        if (!rule.enabled || rule.timeframes.isEmpty()) return;
        long now = System.currentTimeMillis();
        boolean appActive = snap.ts > 0 && now - snap.ts < APP_ACTIVE_MS;
        int need = Math.max(250, rule.rsiLength + rule.stochLength + rule.kSmoothing + 50);
        Map<String, String> symbols = new LinkedHashMap<>();
        for (WidgetSnapshot.Bot b : snap.bots) {
            if (b.symbol == null || b.symbol.isEmpty() || "canceled".equals(b.status)) continue;
            if (!symbols.containsKey(b.symbol)) {
                String name = b.shortName != null && !b.shortName.isEmpty() ? b.shortName : b.symbol.split("_")[0];
                symbols.put(b.symbol, name);
            }
        }
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor edit = prefs.edit();
        Set<String> seen = new LinkedHashSet<>();
        for (Map.Entry<String, String> sym : symbols.entrySet()) {
            Map<String, double[]> readings = new LinkedHashMap<>();
            for (String tf : rule.timeframes) {
                try {
                    List<double[]> candles = client.klines(sym.getKey(), pionexInterval(tf), need);
                    long iv = intervalMs(tf);
                    List<double[]> closed = new ArrayList<>();
                    for (double[] c : candles) if ((long) c[0] + iv <= now) closed.add(c);
                    if (closed.isEmpty()) continue;
                    double[] closes = new double[closed.size()];
                    for (int i = 0; i < closes.length; i++) closes[i] = closed.get(i)[1];
                    double k = StochRsiCalc.lastK(closes, rule.rsiLength, rule.stochLength, rule.kSmoothing);
                    if (!Double.isNaN(k)) readings.put(tf, new double[] {k, closed.get(closed.size() - 1)[0]});
                } catch (Exception ignored) {
                    // Skip this timeframe this time; the next run tries again.
                }
            }
            State state = State.parse(prefs.getString(sym.getKey(), null));
            List<Event> events = check(rule, readings, state);
            edit.putString(sym.getKey(), state.toJson());
            seen.add(sym.getKey());
            if (appActive) continue;
            for (Event e : events) {
                String[] msg = describe(sym.getValue(), e);
                Notifier.show(ctx, msg[0], msg[1], "stoch_rsi:" + sym.getKey() + ":" + e.zone);
            }
        }
        edit.apply();
    }
}
