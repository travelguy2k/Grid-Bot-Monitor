package app.gridwatch.monitor;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Minimal read-only Pionex client for the background job, widget, and resume watcher market reads.
 * It can only send GET requests to the five paths below; it has no code path for pause, resume or
 * anything else. (Allowlisted background resume POSTs live exclusively in ResumeClient.)
 */
public final class PionexReadClient {

    static final String BASE = "https://api.pionex.com";

    static final Set<String> ALLOWED_GET = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "/api/v1/bot/orders",
        "/api/v1/bot/orders/futuresGrid/order",
        "/api/v1/bot/orders/spotGrid/order",
        "/api/v1/market/tickers",
        "/api/v1/market/klines"
    )));

    public static final class PionexException extends IOException {
        public final String code;
        public final int httpStatus;

        PionexException(String code, String message) {
            this(code, message, 0);
        }

        PionexException(String code, String message, int httpStatus) {
            super(message);
            this.code = code;
            this.httpStatus = httpStatus;
        }

        public boolean isRateLimited() {
            return httpStatus == 429 || "RATE_LIMITED".equals(code);
        }
    }

    /** What the widget needs from one bot. */
    public static final class BotInfo {
        public String id;
        public String kind;
        public String symbol;
        public String status;
        public Double gridProfit;
        /** Completed grids so far (exchangeOrderPairedCount). */
        public Double completedGrids;
        public double lower;
        public double upper;
        public int rows;
        public String gridMode;
        public boolean coinMargined;
    }

    private final String key;
    private final String secret;

    public PionexReadClient(String key, String secret) {
        this.key = key;
        this.secret = secret;
    }

    // ------------------------------------------------------------------ requests

    JSONObject get(String path, Map<String, String> query, boolean signed) throws IOException {
        if (!ALLOWED_GET.contains(path)) throw new PionexException("BLOCKED", "Blocked: GET " + path);
        Map<String, String> q = new HashMap<>(query);
        Map<String, String> headers = new HashMap<>();
        if (signed) {
            q.put("timestamp", String.valueOf(System.currentTimeMillis()));
            String sig = PionexSigner.hmacSha256Hex(secret, PionexSigner.message("GET", path, q, null));
            headers.put("PIONEX-KEY", key);
            headers.put("PIONEX-SIGNATURE", sig);
        }
        String qs = PionexSigner.canonicalQuery(q);
        URL url = new URL(BASE + path + (qs.isEmpty() ? "" : "?" + qs));
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        try {
            c.setRequestMethod("GET");
            c.setConnectTimeout(10_000);
            c.setReadTimeout(15_000);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            for (Map.Entry<String, String> h : headers.entrySet()) c.setRequestProperty(h.getKey(), h.getValue());
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String body = in == null ? "" : readAll(in);
            return parseEnvelope(status, body);
        } finally {
            c.disconnect();
        }
    }

    static JSONObject parseEnvelope(int status, String body) throws PionexException {
        JSONObject j;
        try {
            j = new JSONObject(body);
        } catch (JSONException e) {
            if (status == 429) throw new PionexException("RATE_LIMITED", "Too many requests", status);
            throw new PionexException("BAD_RESPONSE", "Unexpected response (HTTP " + status + ")", status);
        }
        boolean failed = (j.has("result") && !j.optBoolean("result", true))
            || (!j.has("result") && j.has("code") && j.optInt("code", 0) != 0)
            || status >= 400;
        if (failed) {
            String code = j.optString("reason", j.optString("code", "HTTP_" + status));
            throw new PionexException(code, j.optString("message", "Pionex refused the request"), status);
        }
        JSONObject data = j.optJSONObject("data");
        return data == null ? new JSONObject() : data;
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toString(StandardCharsets.UTF_8.name());
    }

    // ------------------------------------------------------------------ reads

    public Double lastPrice(String symbol) throws IOException {
        Map<String, String> q = new HashMap<>();
        q.put("symbol", symbol);
        JSONArray t = get("/api/v1/market/tickers", q, false).optJSONArray("tickers");
        if (t == null || t.length() == 0) return null;
        return num(t.optJSONObject(0).opt("close"));
    }

    /**
     * Public candles, oldest first: each is {openTime, close}. Pionex returns newest first and caps
     * limit at 500. The newest candle is still forming; the caller keeps closed ones only.
     */
    public List<double[]> klines(String symbol, String interval, int limit) throws IOException {
        Map<String, String> q = new HashMap<>();
        q.put("symbol", symbol);
        q.put("interval", interval);
        q.put("limit", String.valueOf(Math.min(500, Math.max(1, limit))));
        JSONArray k = get("/api/v1/market/klines", q, false).optJSONArray("klines");
        List<double[]> out = new ArrayList<>();
        if (k == null) return out;
        for (int i = 0; i < k.length(); i++) {
            JSONObject o = k.optJSONObject(i);
            if (o == null) continue;
            Double t = num(o.opt("time"));
            Double c = num(o.opt("close"));
            if (t != null && c != null) out.add(new double[] {t, c});
        }
        out.sort((a, b) -> Double.compare(a[0], b[0]));
        return out;
    }

    /**
     * Public candles with high, low, and close, oldest first. Pionex returns newest first and caps
     * limit at 500. Each candle is marked closed at fetch time using ResumeWatchEngine.isCandleClosedAt.
     */
    public List<ResumeRules.Candle> klinesCandles(
            String symbol, String interval, int limit, long intervalMs, long now) throws IOException {
        Map<String, String> q = new HashMap<>();
        q.put("symbol", symbol);
        q.put("interval", interval);
        q.put("limit", String.valueOf(Math.min(500, Math.max(1, limit))));
        JSONArray k = get("/api/v1/market/klines", q, false).optJSONArray("klines");
        List<ResumeRules.Candle> out = new ArrayList<>();
        if (k == null) return out;
        for (int i = 0; i < k.length(); i++) {
            JSONObject o = k.optJSONObject(i);
            if (o == null) continue;
            Double t = num(o.opt("time"));
            Double c = num(o.opt("close"));
            if (t == null || c == null) continue;
            Double h = num(o.opt("high"));
            Double l = num(o.opt("low"));
            long openTime = t.longValue();
            double high = h != null ? h : c;
            double low = l != null ? l : c;
            boolean closed = ResumeWatchEngine.isCandleClosedAt(openTime, intervalMs, now);
            out.add(new ResumeRules.Candle(openTime, high, low, c, closed));
        }
        out.sort((a, b) -> Long.compare(a.openTime, b.openTime));
        return out;
    }

    /** Running and paused bots (not cancelled), with their grid and profit. */
    public List<BotInfo> bots() throws IOException {
        List<BotInfo> out = new ArrayList<>();
        String pageToken = null;
        for (int page = 0; page < 10; page++) {
            Map<String, String> q = new HashMap<>();
            if (pageToken != null) q.put("pageToken", pageToken);
            JSONObject d = get("/api/v1/bot/orders", q, true);
            JSONArray results = d.optJSONArray("results");
            if (results != null) {
                for (int i = 0; i < results.length(); i++) {
                    BotInfo b = summary(results.optJSONObject(i));
                    if (b != null && !"canceled".equals(b.status)) out.add(b);
                }
            }
            String next = d.optString("nextPageToken", "");
            if (next.isEmpty() || next.equals(pageToken)) break;
            pageToken = next;
        }
        for (BotInfo b : out) {
            String path = "futures_grid".equals(b.kind) ? "/api/v1/bot/orders/futuresGrid/order"
                : "spot_grid".equals(b.kind) ? "/api/v1/bot/orders/spotGrid/order" : null;
            if (path == null) continue;
            Map<String, String> q = new HashMap<>();
            q.put("buOrderId", b.id);
            JSONObject r = get(path, q, true);
            JSONObject data = r.optJSONObject("buOrderData");
            if (data == null) data = new JSONObject();
            String raw = data.optString("status", r.optString("status", ""));
            if (!raw.isEmpty()) b.status = mapStatus(raw);
            b.gridProfit = num(data.opt("gridProfit"));
            b.completedGrids = num(data.opt("exchangeOrderPairedCount"));
            Double top = num(data.opt("top"));
            Double bottom = num(data.opt("bottom"));
            Double row = num(data.opt("row"));
            b.upper = top == null ? 0 : top;
            b.lower = bottom == null ? 0 : bottom;
            b.rows = row == null ? 0 : row.intValue();
            b.gridMode = "geometric".equals(data.optString("gridType")) ? "geometric" : "arithmetic";
            if (b.coinMargined) {
                // Contract prices are XRP per USDT: show USDT per XRP like Pionex's app (see core mappers.ts).
                double up = b.lower > 0 ? 1 / b.lower : 0;
                double lo = b.upper > 0 ? 1 / b.upper : 0;
                b.upper = up;
                b.lower = lo;
                if (!"geometric".equals(b.gridMode)) b.gridMode = "inverse";
                // "row" counts grid lines for these bots: one fewer gap (see core mappers.ts).
                b.rows = Math.max(1, b.rows - 1);
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ mapping (mirrors core/pionex/mappers.ts)

    static BotInfo summary(JSONObject r) {
        if (r == null) return null;
        String kind = r.optString("buOrderType");
        if (!Arrays.asList("futures_grid", "spot_grid", "future_hedge_grid", "smart_copy").contains(kind)) return null;
        JSONObject data = r.optJSONObject("buOrderData");
        String raw = data != null ? data.optString("status", "") : "";
        if (raw.isEmpty()) raw = r.optString("status", "");
        BotInfo b = new BotInfo();
        b.id = r.optString("buOrderId");
        b.kind = kind;
        b.symbol = marketSymbol(kind, r.optString("base"), r.optString("quote"));
        b.coinMargined = !"spot_grid".equals(kind) && coinMargined(r.optString("base"));
        b.status = mapStatus(raw);
        return b;
    }

    /** Coin-margined futures grids come as base "USDT.PERP", quote "XRP". */
    static boolean coinMargined(String base) {
        return base.toUpperCase().matches("USDT?(\\.PERP)?");
    }

    static String marketSymbol(String kind, String base, String quote) {
        // Coin-margined grids use the XRP_USDT_PERP market, the way Pionex's app shows them.
        if (!"spot_grid".equals(kind) && coinMargined(base)) return quote + "_USDT_PERP";
        boolean perp = base.toUpperCase().endsWith(".PERP");
        String coin = perp ? base.substring(0, base.length() - 5) : base;
        boolean futures = !"spot_grid".equals(kind) || perp;
        return futures ? coin + "_" + quote + "_PERP" : coin + "_" + quote;
    }

    private static final Map<String, String> STATUS = new HashMap<>();
    static {
        STATUS.put("running", "running");
        STATUS.put("paused", "paused");
        STATUS.put("pre_pause", "pausing");
        STATUS.put("pausing", "pausing");
        STATUS.put("pre_resume", "resuming");
        STATUS.put("resuming", "resuming");
        for (String s : new String[] {"prepare", "lock_currency", "condition_lock", "open_position", "init_grid"}) {
            STATUS.put(s, "starting");
        }
        for (String s : new String[] {"adjust_params", "adjust_params_open_position", "adjust_params_init_grid"}) {
            STATUS.put(s, "adjusting");
        }
        for (String s : new String[] {"destroy_grid", "close_position", "unlock_currency"}) STATUS.put(s, "closing");
        STATUS.put("canceled", "canceled");
        STATUS.put("cancelled", "canceled");
    }

    static String mapStatus(String raw) {
        String s = STATUS.get(raw.toLowerCase());
        return s == null ? "unknown" : s;
    }

    static Double num(Object v) {
        if (v == null || v == JSONObject.NULL) return null;
        try {
            double d = v instanceof Number ? ((Number) v).doubleValue() : Double.parseDouble(String.valueOf(v));
            return Double.isFinite(d) ? d : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
