package app.gridwatch.monitor;

import android.content.Context;
import android.content.SharedPreferences;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The latest data the widget shows. The app writes it while open (see platform/native.ts,
 * WidgetSnapshot) and the background job refreshes bot status, prices and today's profit.
 * Widgets only ever read this; they never call Pionex or any server themselves.
 */
public final class WidgetSnapshot {

    private static final String PREFS = "gridwatch_widget";

    public static final class Bot {
        public String id;
        public String kind;
        public String symbol;
        public String shortName;
        public String status;
        public Double price;
        public int precision;
        public Double todayProfit;
        public Double dayStartGridProfit;
        public Double gridProfit;
        public Double completedGrids;
        public Double dayStartGrids;
        public Double gridsToday;
        public Double lower;
        public Double upper;
        public int rows;
        public String gridMode;
        /** Grid line the bot was paused at (the app's pause counter); null when not paused. */
        public Double pauseLine;
        /** True for coin-margined futures grids, where gridProfit / todayProfit are in the coin, not USDT. */
        public boolean coinMargined;
        /** Daily (or rolling 24h) low and high prices for the wide widget's range bar. */
        public Double dayLow;
        public Double dayHigh;

        /** Today's grid profit in USD (coin-margined bots earn in the coin, so multiply by price). */
        public Double todayProfitUsd() {
            if (todayProfit == null) return null;
            if (!coinMargined) return todayProfit;
            return price != null && price > 0 ? todayProfit * price : null;
        }
    }

    public long ts;
    public String dayKey;
    public Double equity;
    public Double todayPnl;
    /** When the background job last refreshed (0 = only the app has written). */
    public long refreshedAt;
    /** Local date the background job last reset the day's baseline. */
    public String baseDate;
    public final List<Bot> bots = new ArrayList<>();
    /** Stoch RSI alert rule the app wrote (null = none). Alerts only, never pause or resume. */
    public JSONObject stochAlert;

    static Double optD(JSONObject o, String k) {
        if (o == null || !o.has(k) || o.isNull(k)) return null;
        double d = o.optDouble(k, Double.NaN);
        return Double.isNaN(d) ? null : d;
    }

    public static WidgetSnapshot parse(String json) {
        WidgetSnapshot s = new WidgetSnapshot();
        if (json == null) return s;
        try {
            JSONObject j = new JSONObject(json);
            s.ts = j.optLong("ts", 0);
            s.dayKey = j.optString("dayKey", "");
            s.equity = optD(j, "equity");
            s.todayPnl = optD(j, "todayPnl");
            s.refreshedAt = j.optLong("refreshedAt", 0);
            s.baseDate = j.optString("baseDate", "");
            s.stochAlert = j.optJSONObject("stochAlert");
            JSONArray arr = j.optJSONArray("bots");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject b = arr.optJSONObject(i);
                    if (b == null) continue;
                    Bot x = new Bot();
                    x.id = b.optString("id");
                    x.kind = b.optString("kind");
                    x.symbol = b.optString("symbol");
                    x.shortName = b.optString("short", x.symbol);
                    x.status = b.optString("status");
                    x.price = optD(b, "price");
                    x.precision = b.optInt("precision", 4);
                    x.todayProfit = optD(b, "todayProfit");
                    x.dayStartGridProfit = optD(b, "dayStartGridProfit");
                    x.gridProfit = optD(b, "gridProfit");
                    x.completedGrids = optD(b, "completedGrids");
                    x.dayStartGrids = optD(b, "dayStartGrids");
                    x.gridsToday = optD(b, "gridsToday");
                    x.pauseLine = optD(b, "pauseLine");
                    x.coinMargined = b.optBoolean("coinMargined", false);
                    x.dayLow = optD(b, "dayLow");
                    x.dayHigh = optD(b, "dayHigh");
                    JSONObject g = b.optJSONObject("grid");
                    if (g != null) {
                        x.lower = optD(g, "lower");
                        x.upper = optD(g, "upper");
                        x.rows = g.optInt("rows", 0);
                        x.gridMode = g.optString("mode", "arithmetic");
                    }
                    s.bots.add(x);
                }
            }
        } catch (JSONException ignored) {
            // A bad snapshot just shows the empty widget.
        }
        return s;
    }

    public String toJson() {
        try {
            JSONObject j = new JSONObject();
            j.put("ts", ts);
            j.put("dayKey", dayKey == null ? "" : dayKey);
            j.put("equity", equity == null ? JSONObject.NULL : equity);
            j.put("todayPnl", todayPnl == null ? JSONObject.NULL : todayPnl);
            j.put("refreshedAt", refreshedAt);
            j.put("baseDate", baseDate == null ? "" : baseDate);
            JSONArray arr = new JSONArray();
            for (Bot b : bots) {
                JSONObject o = new JSONObject();
                o.put("id", b.id);
                o.put("kind", b.kind);
                o.put("symbol", b.symbol);
                o.put("short", b.shortName);
                o.put("status", b.status);
                o.put("price", b.price == null ? JSONObject.NULL : b.price);
                o.put("precision", b.precision);
                o.put("todayProfit", b.todayProfit == null ? JSONObject.NULL : b.todayProfit);
                o.put("dayStartGridProfit", b.dayStartGridProfit == null ? JSONObject.NULL : b.dayStartGridProfit);
                o.put("gridProfit", b.gridProfit == null ? JSONObject.NULL : b.gridProfit);
                o.put("completedGrids", b.completedGrids == null ? JSONObject.NULL : b.completedGrids);
                o.put("dayStartGrids", b.dayStartGrids == null ? JSONObject.NULL : b.dayStartGrids);
                o.put("gridsToday", b.gridsToday == null ? JSONObject.NULL : b.gridsToday);
                o.put("pauseLine", b.pauseLine == null ? JSONObject.NULL : b.pauseLine);
                o.put("coinMargined", b.coinMargined);
                o.put("dayLow", b.dayLow == null ? JSONObject.NULL : b.dayLow);
                o.put("dayHigh", b.dayHigh == null ? JSONObject.NULL : b.dayHigh);
                if (b.lower != null && b.upper != null && b.rows > 0) {
                    JSONObject g = new JSONObject();
                    g.put("lower", b.lower);
                    g.put("upper", b.upper);
                    g.put("rows", b.rows);
                    g.put("mode", b.gridMode == null ? "arithmetic" : b.gridMode);
                    o.put("grid", g);
                }
                arr.put(o);
            }
            j.put("bots", arr);
            if (stochAlert != null) j.put("stochAlert", stochAlert);
            return j.toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    /** Sum of today's grid profit in USD over all bots, or null when none is known. */
    public Double todayGridProfit() {
        Double sum = null;
        for (Bot b : bots) {
            Double usd = b.todayProfitUsd();
            if (usd != null) sum = (sum == null ? 0 : sum) + usd;
        }
        return sum;
    }

    public static String localDate(long ms) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(ms));
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static WidgetSnapshot load(Context ctx) {
        return parse(prefs(ctx).getString("snapshot", null));
    }

    /** From the app: keep the background job's day baseline and any known dayLow/dayHigh if the app hasn't seeded candles yet. */
    public static void saveFromApp(Context ctx, String json) {
        WidgetSnapshot next = parse(json);
        WidgetSnapshot prev = load(ctx);
        next.baseDate = prev.baseDate;
        next.refreshedAt = 0;
        if (next.dayKey != null && next.dayKey.equals(prev.dayKey)) {
            for (Bot b : next.bots) {
                if (b.dayLow != null && b.dayHigh != null) continue;
                for (Bot p : prev.bots) {
                    if (b.id != null && b.id.equals(p.id)) {
                        if (b.dayLow == null) b.dayLow = p.dayLow;
                        if (b.dayHigh == null) b.dayHigh = p.dayHigh;
                        break;
                    }
                }
            }
        }
        prefs(ctx).edit().putString("snapshot", next.toJson()).apply();
    }

    public void save(Context ctx) {
        prefs(ctx).edit().putString("snapshot", toJson()).apply();
    }

    public static void clear(Context ctx) {
        prefs(ctx).edit().clear().apply();
    }
}
