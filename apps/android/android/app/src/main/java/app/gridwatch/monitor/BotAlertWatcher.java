package app.gridwatch.monitor;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONObject;

/**
 * Bot alerts while the app is closed: paused, running again, stopped, near the grid's top or bottom,
 * outside the range. They are ordinary phone notifications, so a paired watch (Huawei Health,
 * Galaxy Wearable…) shows them too. Mirrors packages/core/src/alerts/edgeAlert.ts. Alerts only:
 * nothing here pauses or resumes a bot.
 */
public final class BotAlertWatcher {

    private static final String PREFS = "gridwatch_bot_alert";

    private BotAlertWatcher() {}

    /** Settings the app wrote into the snapshot (enabled = the app's Notifications switch). */
    public static final class Rule {
        public boolean enabled;
        public int nearEdgeLines = 2;

        static Rule parse(JSONObject j) {
            Rule r = new Rule();
            if (j == null) return r;
            r.enabled = j.optBoolean("enabled", false);
            r.nearEdgeLines = Math.max(0, j.optInt("nearEdgeLines", 2));
            return r;
        }
    }

    // ------------------------------------------------------------------ pure logic (unit-tested)

    static String zone(WidgetSnapshot.Bot b, double price, int nearLines) {
        if (b.lower == null || b.upper == null || !(b.upper > b.lower) || b.rows < 1 || !(price > 0)) return "in";
        if (price < b.lower) return "out_low";
        if (price > b.upper) return "out_high";
        if (nearLines <= 0) return "in";
        double c = GaugeRenderer.coord(b, price);
        if (c <= nearLines) return "near_low";
        if (b.rows - c <= nearLines) return "near_high";
        return "in";
    }

    static boolean edgeDue(String prev, String next) {
        if (prev == null || prev.isEmpty() || prev.equals(next) || "in".equals(next)) return false;
        if ("out_low".equals(prev) && "near_low".equals(next)) return false;
        if ("out_high".equals(prev) && "near_high".equals(next)) return false;
        return true;
    }

    /** Only settled states count; "pausing", "resuming" and the like keep the last one. */
    static boolean settled(String status) {
        return "running".equals(status) || "paused".equals(status);
    }

    static String[] describeEdge(String name, String zone, WidgetSnapshot.Bot b, double price) {
        double c = Math.max(0, GaugeRenderer.coord(b, price));
        String p = GaugeRenderer.fmt4(price);
        switch (zone) {
            case "near_low":
                return new String[] {name + " near bottom of grid", "Price " + p + ", "
                    + String.format(Locale.US, "%.1f", c) + " lines above the lowest line " + GaugeRenderer.fmt4(b.lower) + "."};
            case "near_high":
                return new String[] {name + " near top of grid", "Price " + p + ", "
                    + String.format(Locale.US, "%.1f", b.rows - c) + " lines below the highest line " + GaugeRenderer.fmt4(b.upper) + "."};
            case "out_low":
                return new String[] {name + " below grid range", "Price " + p + " is under " + GaugeRenderer.fmt4(b.lower) + ". The bot has stopped trading."};
            default:
                return new String[] {name + " above grid range", "Price " + p + " is over " + GaugeRenderer.fmt4(b.upper) + ". The bot has stopped trading."};
        }
    }

    static String[] describeStatus(String name, String from, String to) {
        if ("paused".equals(to)) return new String[] {name + " bot paused", "It stopped placing grid orders."};
        if ("running".equals(to)) return new String[] {name + " bot running again", "It was " + from + "."};
        return new String[] {name + " bot stopped", "It's no longer in your Pionex bot list."};
    }

    /** One notification: {tag, title, body}. */
    static final class Alert {
        final String tag;
        final String title;
        final String body;
        Alert(String tag, String[] msg) {
            this.tag = tag;
            this.title = msg[0];
            this.body = msg[1];
        }
    }

    /**
     * Compares this check with the last one (state = bot id → "status|zone|name"; updated in place) and
     * returns the alerts due. The first sighting of a bot is only a baseline.
     */
    static List<Alert> check(Rule rule, List<WidgetSnapshot.Bot> bots, Map<String, String> state) {
        List<Alert> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (WidgetSnapshot.Bot b : bots) {
            if (b.id == null || b.id.isEmpty()) continue;
            seen.add(b.id);
            String name = b.shortName != null && !b.shortName.isEmpty() ? b.shortName
                : (b.symbol == null ? "Bot" : b.symbol.split("_")[0]);
            String[] prev = split(state.get(b.id));
            String status = settled(b.status) ? b.status : prev[0];
            String zone = "running".equals(b.status) && b.price != null ? zone(b, b.price, rule.nearEdgeLines) : "";
            if (prev[0] != null && status != null && !prev[0].equals(status)) {
                out.add(new Alert("bot_status:" + b.id, describeStatus(name, prev[0], status)));
            }
            if (!zone.isEmpty() && edgeDue(prev[1], zone)) {
                out.add(new Alert("bot_edge:" + b.id, describeEdge(name, zone, b, b.price)));
            }
            state.put(b.id, (status == null ? "" : status) + "|" + zone + "|" + name.replace("|", ""));
        }
        for (String id : new ArrayList<>(state.keySet())) {
            if (seen.contains(id)) continue;
            String name = split(state.get(id))[2];
            out.add(new Alert("bot_status:" + id, describeStatus(name == null ? "A" : name, null, "canceled")));
            state.remove(id);
        }
        return out;
    }

    /** "status|zone|name" → three parts, empty ones as null. */
    static String[] split(String s) {
        String[] out = new String[3];
        if (s == null) return out;
        String[] p = s.split("\\|", -1);
        for (int i = 0; i < 3 && i < p.length; i++) out[i] = p[i].isEmpty() ? null : p[i];
        return out;
    }

    // ------------------------------------------------------------------ Android glue

    /** After the background job refreshed bots. Keeps the baseline even while the app is open. */
    static void run(Context ctx, WidgetSnapshot snap) {
        Rule rule = Rule.parse(snap.botAlerts);
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        Map<String, String> state = new java.util.LinkedHashMap<>();
        for (Map.Entry<String, ?> e : prefs.getAll().entrySet()) state.put(e.getKey(), String.valueOf(e.getValue()));
        List<Alert> alerts = check(rule, snap.bots, state);
        SharedPreferences.Editor edit = prefs.edit().clear();
        for (Map.Entry<String, String> e : state.entrySet()) edit.putString(e.getKey(), e.getValue());
        edit.apply();
        long now = System.currentTimeMillis();
        boolean appActive = snap.ts > 0 && now - snap.ts < StochAlertWatcher.APP_ACTIVE_MS;
        if (!rule.enabled || appActive) return;
        for (Alert a : alerts) Notifier.show(ctx, a.title, a.body, a.tag);
    }
}
