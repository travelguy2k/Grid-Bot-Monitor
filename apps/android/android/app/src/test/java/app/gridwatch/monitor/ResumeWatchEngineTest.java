package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** Pure-JVM unit tests for ResumeWatchEngine using in-memory fakes (never contacts Pionex). */
public class ResumeWatchEngineTest {

    // ------------------------------------------------------------------ fakes

    private static final class FakeStorage implements ResumePlanStore.Storage {
        String data;
        int putCount;

        @Override
        public String get() {
            return data;
        }

        @Override
        public boolean put(String value) {
            putCount++;
            data = value;
            return true;
        }
    }

    private static final class FakeClock implements ResumeClient.Clock {
        long now;

        FakeClock(long start) {
            this.now = start;
        }

        @Override
        public long now() {
            return now;
        }
    }

    private static final class Alert {
        final String title;
        final String body;
        final String tag;

        Alert(String title, String body, String tag) {
            this.title = title;
            this.body = body;
            this.tag = tag;
        }
    }

    private static final class FakeNotifier implements ResumeWatchEngine.WatchNotifier {
        final List<Alert> alerts = new ArrayList<>();

        @Override
        public void notifyAlert(String title, String body, String tag) {
            alerts.add(new Alert(title, body, tag));
        }
    }

    private static final class FakeMarketData implements ResumeWatchEngine.MarketData {
        final Map<String, Double> prices = new HashMap<>();
        final Map<String, IOException> priceErrors = new HashMap<>();
        final Map<String, List<ResumeRules.Candle>> klines = new HashMap<>();
        final Map<String, IOException> klineErrors = new HashMap<>();
        final Map<String, String> statuses = new HashMap<>();
        final Map<String, IOException> statusErrors = new HashMap<>();

        int priceCalls;
        int klineCalls;
        int statusCalls;

        void setKlines(String symbol, String tf, List<ResumeRules.Candle> list) {
            klines.put(symbol + "|" + tf, list);
            klineErrors.remove(symbol + "|" + tf);
        }

        void setKlineError(String symbol, String tf, IOException e) {
            klineErrors.put(symbol + "|" + tf, e);
        }

        @Override
        public Double lastPrice(String symbol) throws IOException {
            priceCalls++;
            IOException err = priceErrors.get(symbol);
            if (err != null) throw err;
            return prices.get(symbol);
        }

        @Override
        public List<ResumeRules.Candle> klines(String symbol, String timeframe, int limit, long now)
                throws IOException {
            klineCalls++;
            String key = symbol + "|" + timeframe;
            IOException err = klineErrors.get(key);
            if (err != null) throw err;
            return klines.get(key);
        }

        @Override
        public String botStatus(String botId) throws IOException {
            statusCalls++;
            IOException err = statusErrors.get(botId);
            if (err != null) throw err;
            return statuses.containsKey(botId) ? statuses.get(botId) : "paused";
        }
    }

    private static final class FakeExecutor implements ResumeWatchEngine.Executor {
        final List<String> executedBots = new ArrayList<>();
        ResumeExecutor.Outcome nextOutcome = ResumeExecutor.Outcome.resumed(1);
        Runnable beforeExecute;

        @Override
        public ResumeExecutor.Outcome execute(String botId) {
            executedBots.add(botId);
            if (beforeExecute != null) beforeExecute.run();
            return nextOutcome;
        }
    }

    // ------------------------------------------------------------------ builders

    private static JSONObject baseEntry(
            String planId, String botId, String symbol, long createdAt, long pausedAt, JSONObject plan)
            throws Exception {
        plan.put("id", planId);
        plan.put("botId", botId);
        plan.put("symbol", symbol);
        plan.put("createdAt", createdAt);

        JSONObject entry = new JSONObject();
        entry.put("planId", planId);
        entry.put("botId", botId);
        entry.put("symbol", symbol);
        entry.put("shortName", symbol.split("_")[0]);
        entry.put("plan", plan);
        entry.put("pausedAt", pausedAt);

        JSONObject ss = new JSONObject();
        ss.put("rsiLength", 2);
        ss.put("stochLength", 2);
        ss.put("kSmoothing", 1);
        ss.put("dSmoothing", 1);
        entry.put("stochSettings", ss);

        JSONObject lv = new JSONObject();
        lv.put("overbought", 80.0);
        lv.put("oversold", 20.0);
        entry.put("levels", lv);
        entry.put("coinMargined", false);
        return entry;
    }

    private static JSONObject pricePlan(
            String planId, String botId, String symbol, long now, double up, double down, String executor,
            String antiWickMode, long holdMs, boolean askFirst) throws Exception {
        JSONObject plan = new JSONObject();
        plan.put("combine", "price_only");
        plan.put("minPauseMs", 0L);
        plan.put("askFirst", askFirst);

        JSONObject price = new JSONObject();
        if (!Double.isNaN(up)) price.put("up", up);
        if (!Double.isNaN(down)) price.put("down", down);
        price.put("executor", executor);
        JSONObject aw = new JSONObject();
        aw.put("mode", antiWickMode);
        if ("hold".equals(antiWickMode)) aw.put("ms", holdMs);
        price.put("antiWick", aw);
        plan.put("price", price);

        return baseEntry(planId, botId, symbol, now, now, plan);
    }

    private static JSONObject stochPlan(
            String planId, String botId, String symbol, long now, List<String> tfs, int required,
            String evaluate, String condKind) throws Exception {
        JSONObject plan = new JSONObject();
        plan.put("combine", "stoch_only");
        plan.put("minPauseMs", 0L);
        plan.put("askFirst", false);

        JSONObject stoch = new JSONObject();
        stoch.put("timeframes", new JSONArray(tfs));
        stoch.put("required", required);
        stoch.put("evaluate", evaluate);
        JSONObject cond = new JSONObject();
        cond.put("kind", condKind);
        stoch.put("condition", cond);
        plan.put("stoch", stoch);

        return baseEntry(planId, botId, symbol, now, now, plan);
    }

    /**
     * Builds a series of closed candles ending at lastOpenTime with exact Stoch RSI (2,2,1,1):
     * - closes rising then falling -> last K = 0.0 (oversold)
     * - with bounce = true, appends one strong bounce candle -> last K = 100.0 (crossed up out of OS)
     */
    private static List<ResumeRules.Candle> stochCandles(long lastOpenTime, long tfMs, boolean bounce) {
        double[] closes = bounce
            ? new double[] {100, 101, 102, 103, 100, 90, 80, 70, 95}
            : new double[] {100, 101, 102, 103, 100, 90, 80, 70};
        List<ResumeRules.Candle> out = new ArrayList<>();
        long start = lastOpenTime - (closes.length - 1L) * tfMs;
        for (int i = 0; i < closes.length; i++) {
            long ot = start + i * tfMs;
            double c = closes[i];
            out.add(new ResumeRules.Candle(ot, c, c, c, true));
        }
        return out;
    }

    // ------------------------------------------------------------------ tests

    @Test
    public void devicePriceTriggerFiresExecutesAndFinishesResumed() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // Below target: waits at fast 5 s cadence.
        md.prices.put("XRP_USDT_PERP", 2.40);
        ResumeWatchEngine.StepResult r1 = engine.step();
        assertTrue(r1.hasActivePlans);
        assertEquals(ResumeWatchEngine.FAST_LOOP_MS, r1.nextDelayMs);
        assertTrue(exec.executedBots.isEmpty());

        // Reaches target: claims, executes, finishes resumed + notifies.
        clock.now += 5_000L;
        md.prices.put("XRP_USDT_PERP", 2.55);
        ResumeWatchEngine.StepResult r2 = engine.step();
        assertFalse(r2.hasActivePlans);
        assertEquals(Arrays.asList("b1"), exec.executedBots);
        assertTrue(store.isTombstoned("p1"));
        assertEquals(1, store.listOutcomes().size());
        assertEquals(ResumePlanStore.KIND_RESUMED, store.listOutcomes().get(0).kind);
        assertEquals(2.55, store.listOutcomes().get(0).price, 1e-9);
        assertEquals(1, notif.alerts.size());
        assertTrue(notif.alerts.get(0).title.contains("resumed"));
    }

    @Test
    public void candleClose1mIgnoresPreArmingCandleAndFiresOnPostArmingClose() throws Exception {
        FakeStorage storage = new FakeStorage();
        // Armed at 12:00:10 (610_000 ms).
        FakeClock clock = new FakeClock(610_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "candle_close_1m", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // 11:59 candle closed at 600_000 (BEFORE armedAt 610_000) above 2.50; must NOT fire.
        md.prices.put("XRP_USDT_PERP", 2.45);
        md.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(540_000L, 2.60, 2.45, 2.55, true),
            new ResumeRules.Candle(600_000L, 2.50, 2.40, 2.45, false)
        ));
        ResumeWatchEngine.StepResult r1 = engine.step();
        assertTrue(r1.hasActivePlans);
        assertTrue(exec.executedBots.isEmpty());

        // At 12:01:03 (663_000 ms), 12:00 candle closed at 660_000 >= 610_000 above 2.50 -> fires.
        clock.now = 663_000L;
        md.prices.put("XRP_USDT_PERP", 2.52);
        md.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(540_000L, 2.60, 2.45, 2.55, true),
            new ResumeRules.Candle(600_000L, 2.55, 2.45, 2.52, true),
            new ResumeRules.Candle(660_000L, 2.53, 2.51, 2.52, false)
        ));
        ResumeWatchEngine.StepResult r2 = engine.step();
        assertFalse(r2.hasActivePlans);
        assertEquals(Arrays.asList("b1"), exec.executedBots);
    }

    @Test
    public void pionexExecutedPriceIsNotEvaluatedNatively() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        // stoch_or_price with pionex-executed price: native must not fetch ticker or trigger on price.
        JSONObject plan = new JSONObject();
        plan.put("combine", "stoch_or_price");
        plan.put("minPauseMs", 0L);
        plan.put("askFirst", false);
        JSONObject price = new JSONObject();
        price.put("up", 2.00);
        price.put("executor", "pionex");
        price.put("antiWick", new JSONObject("{\"mode\":\"none\"}"));
        plan.put("price", price);
        JSONObject stoch = new JSONObject();
        stoch.put("timeframes", new JSONArray(Arrays.asList("5m")));
        stoch.put("required", 1);
        stoch.put("evaluate", "candle_close");
        stoch.put("condition", new JSONObject("{\"kind\":\"k_cross_up_out_of_os\"}"));
        plan.put("stoch", stoch);

        JSONArray arr = new JSONArray();
        arr.put(baseEntry("p-pionex", "b1", "XRP_USDT_PERP", clock.now, clock.now, plan));
        assertTrue(store.replacePlans(arr.toString()));

        md.prices.put("XRP_USDT_PERP", 9.99);
        md.setKlines("XRP_USDT_PERP", "5m", stochCandles(600_000L, 300_000L, false));

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        ResumeWatchEngine.StepResult r = engine.step();
        assertTrue(r.hasActivePlans);
        assertEquals(ResumeWatchEngine.SLOW_LOOP_MS, r.nextDelayMs);
        assertEquals(0, md.priceCalls);
        assertTrue(exec.executedBots.isEmpty());
    }

    @Test
    public void notSentReleasesAndRetriesThenMovesToAskingAfter90Seconds() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        md.prices.put("XRP_USDT_PERP", 2.60);
        exec.nextOutcome = ResumeExecutor.Outcome.notSent("Network down", "NETWORK", 0);

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // First trigger at t=1_000_000 -> NOT_SENT -> released back to watching, firstFiredAt preserved.
        ResumeWatchEngine.StepResult r1 = engine.step();
        assertTrue(r1.hasActivePlans);
        assertTrue(r1.hadNetworkError);
        assertEquals(1, exec.executedBots.size());
        ResumePlanStore.StoredPlan after1 = store.getPlan("p1");
        assertEquals(ResumePlanStore.STATUS_WATCHING, after1.status);
        assertEquals(1_000_000L, after1.firstFiredAt);
        assertTrue(notif.alerts.isEmpty());

        // Retry at +30 s -> still NOT_SENT -> released again.
        clock.now = 1_030_000L;
        engine.step();
        assertEquals(2, exec.executedBots.size());
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p1").status);

        // At +90 s since firstFiredAt -> moves to asking + notification, NO 3rd execute call.
        clock.now = 1_090_000L;
        ResumeWatchEngine.StepResult r3 = engine.step();
        assertFalse(r3.hasActivePlans);
        assertEquals(2, exec.executedBots.size());
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p1").status);
        assertEquals(1, store.listOutcomes().size());
        assertEquals(ResumePlanStore.KIND_ASKING, store.listOutcomes().get(0).kind);
        assertEquals(1, notif.alerts.size());
        assertTrue(notif.alerts.get(0).body.contains("Resume now?"));
    }

    @Test
    public void staleServiceClaimsAtStartupAndStaleAppClaimsAfter120sNeverAutoSend() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p-svc-run", "b-svc-run", "XRP_USDT_PERP", clock.now, 2.5, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p-svc-pause", "b-svc-pause", "BTC_USDT_PERP", clock.now, 90000, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p-svc-retry", "b-svc-retry", "ETH_USDT_PERP", clock.now, 3000, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p-app-fresh", "b-app-fresh", "SOL_USDT_PERP", clock.now, 200, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p-app-stale", "b-app-stale", "ADA_USDT_PERP", clock.now, 1.0, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        // Simulate crash leaving 3 service claims and 1 old app claim (at t=1_000_000).
        assertTrue(store.claim("p-svc-run", "service"));
        assertTrue(store.claim("p-svc-pause", "service"));
        assertTrue(store.claim("p-svc-retry", "service"));
        assertTrue(store.claim("p-app-stale", "app"));

        // Advance 130 s, then create a fresh app claim (age 0 s < 120 s).
        clock.now = 1_130_000L;
        assertTrue(store.claim("p-app-fresh", "app"));

        md.statuses.put("b-svc-run", "running");
        md.statuses.put("b-svc-pause", "paused");
        md.statusErrors.put("b-svc-retry", new SocketTimeoutException("offline"));
        md.statuses.put("b-app-stale", "paused");
        md.statuses.put("b-app-fresh", "paused");

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        ResumeWatchEngine.StepResult r1 = engine.step();

        // Never sent any resume POST automatically.
        assertTrue(exec.executedBots.isEmpty());
        // Service running -> resumed & tombstoned.
        assertEquals(ResumePlanStore.STATUS_RESUMED, store.getPlan("p-svc-run").status);
        assertTrue(store.isTombstoned("p-svc-run"));
        // Service paused -> asking + notification.
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-svc-pause").status);
        // Service unreadable -> stayed firing, will retry on next loop.
        assertEquals(ResumePlanStore.STATUS_FIRING, store.getPlan("p-svc-retry").status);
        // Stale app claim (>120 s) paused -> asking + notification.
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-app-stale").status);
        // Fresh app claim (<120 s) -> left completely alone in firing.
        assertEquals(ResumePlanStore.STATUS_FIRING, store.getPlan("p-app-fresh").status);
        assertTrue(r1.hasActivePlans);

        // Next loop: b-svc-retry becomes readable ("running") -> resolved as resumed; p-app-fresh still untouched.
        md.statusErrors.remove("b-svc-retry");
        md.statuses.put("b-svc-retry", "running");
        clock.now += 15_000L;
        engine.step();
        assertEquals(ResumePlanStore.STATUS_RESUMED, store.getPlan("p-svc-retry").status);
        assertEquals(ResumePlanStore.STATUS_FIRING, store.getPlan("p-app-fresh").status);
        assertTrue(exec.executedBots.isEmpty());
    }

    @Test
    public void multiTimeframeStochAtomicFeedAndUnchangedStateAvoidsDiskWrites() throws Exception {
        FakeStorage storage = new FakeStorage();
        // Start at 10_805_000 (5 s into a 15m/5m bucket aligned at 10_800_000).
        FakeClock clock = new FakeClock(10_805_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(stochPlan("p-mtf", "b1", "XRP_USDT_PERP", clock.now,
            Arrays.asList("5m", "15m"), 2, "candle_close", "k_cross_up_out_of_os"));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // Pass 1: 5m succeeds, 15m fails -> NEITHER is fed and lastWatchedAt does NOT advance.
        long initialWatched = store.getPlan("p-mtf").lastWatchedAt;
        md.setKlines("XRP_USDT_PERP", "5m", stochCandles(10_500_000L, 300_000L, false));
        md.setKlineError("XRP_USDT_PERP", "15m", new IOException("timeout"));
        clock.now = 10_810_000L;
        ResumeWatchEngine.StepResult r1 = engine.step();
        assertTrue(r1.hadNetworkError);
        assertNull(store.getPlan("p-mtf").trackerState);
        assertEquals(initialWatched, store.getPlan("p-mtf").lastWatchedAt);

        // Pass 2: both 5m and 15m succeed (both oversold K=0) -> both fed and persisted.
        md.setKlines("XRP_USDT_PERP", "15m", stochCandles(9_900_000L, 900_000L, false));
        clock.now = 10_815_000L;
        int putsBefore = storage.putCount;
        engine.step();
        assertEquals(putsBefore + 1, storage.putCount);
        assertNotNull(store.getPlan("p-mtf").trackerState);
        assertEquals(10_815_000L, store.getPlan("p-mtf").lastWatchedAt);

        // Pass 3 (+15 s, < 30 s, same candles): tracker state unchanged -> NO disk write.
        clock.now = 10_830_000L;
        int putsAfter2 = storage.putCount;
        engine.step();
        assertEquals(putsAfter2, storage.putCount);

        // Pass 4 (+30 s since last persist, same candles): 30 s elapsed -> persists lastWatchedAt.
        clock.now = 10_845_000L;
        engine.step();
        assertEquals(putsAfter2 + 1, storage.putCount);
        assertEquals(10_845_000L, store.getPlan("p-mtf").lastWatchedAt);

        // Steady watching up to 11_690_000 (within 90 s between ticks), then 15m/5m close at 11_700_000.
        for (long t = 10_900_000L; t <= 11_690_000L; t += 70_000L) {
            clock.now = t;
            engine.step();
        }
        clock.now = 11_690_000L;
        engine.step();
        assertTrue(exec.executedBots.isEmpty());

        // At 11_703_000 (3 s after 11_700_000 close), both 5m (openTime 11_400_000) and 15m (openTime 10_800_000) bounce to K=100.
        clock.now = 11_703_000L;
        md.setKlines("XRP_USDT_PERP", "5m", stochCandles(11_400_000L, 300_000L, true));
        md.setKlines("XRP_USDT_PERP", "15m", stochCandles(10_800_000L, 900_000L, true));
        ResumeWatchEngine.StepResult rFire = engine.step();
        assertFalse(rFire.hasActivePlans);
        assertEquals(Arrays.asList("b1"), exec.executedBots);
        assertTrue(store.isTombstoned("p-mtf"));
    }

    @Test
    public void networkAndRateLimitErrorsBackOff5_10_20_30AndRecover() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // 1st failure: IOException -> 5 s.
        md.priceErrors.put("XRP_USDT_PERP", new SocketTimeoutException("timeout"));
        assertEquals(5_000L, engine.step().nextDelayMs);

        // 2nd failure: HTTP 429 -> 10 s.
        clock.now += 5_000L;
        md.priceErrors.put("XRP_USDT_PERP", new PionexReadClient.PionexException("RATE_LIMITED", "429", 429));
        assertEquals(10_000L, engine.step().nextDelayMs);

        // 3rd failure -> 20 s.
        clock.now += 10_000L;
        assertEquals(20_000L, engine.step().nextDelayMs);

        // 4th failure -> 30 s cap.
        clock.now += 20_000L;
        assertEquals(30_000L, engine.step().nextDelayMs);

        // 5th failure -> stays at 30 s cap.
        clock.now += 30_000L;
        assertEquals(30_000L, engine.step().nextDelayMs);

        // Recovery -> resets back to 5 s.
        clock.now += 30_000L;
        md.priceErrors.remove("XRP_USDT_PERP");
        md.prices.put("XRP_USDT_PERP", 2.10);
        // Note: 95 s passed since start -> gap! Provide clean gap 1m candles so gap closes cleanly.
        md.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(1_020_000L, 2.20, 2.00, 2.10, true),
            new ResumeRules.Candle(1_080_000L, 2.20, 2.05, 2.10, false)
        ));
        ResumeWatchEngine.StepResult recovered = engine.step();
        assertFalse(recovered.hadNetworkError);
        assertEquals(5_000L, recovered.nextDelayMs);
    }

    @Test
    public void gapPriceCrossedAndGapStochTriggeredAskInsteadOfLateResume() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(10_800_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p-gap-price", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        arr.put(stochPlan("p-gap-stoch", "b2", "BTC_USDT_PERP", clock.now,
            Arrays.asList("5m"), 1, "candle_close", "k_cross_up_out_of_os"));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // Jump 10 minutes ahead (> 90 s gap). First fail gap fetches -> must NOT evaluate.
        clock.now = 11_405_000L;
        md.setKlineError("XRP_USDT_PERP", "1m", new IOException("offline"));
        md.setKlineError("BTC_USDT_PERP", "5m", new IOException("offline"));
        engine.step();
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p-gap-price").status);
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p-gap-stoch").status);
        assertTrue(exec.executedBots.isEmpty());

        // Now gap candles arrive: XRP wicked up to 2.55 during gap; BTC crossed up out of OS on 11_100_000 close.
        md.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(10_860_000L, 2.55, 2.30, 2.35, true),
            new ResumeRules.Candle(11_340_000L, 2.40, 2.30, 2.35, true)
        ));
        // Baseline candle openTime=10_500_000 (close=10_800_000 <= gapFrom 10_800_000) has K=0;
        // gap candle openTime=10_800_000 (close=11_100_000 in (10_800_000, 11_405_000]) bounces to K=100.
        md.setKlines("BTC_USDT_PERP", "5m", stochCandles(10_800_000L, 300_000L, true));

        ResumeWatchEngine.StepResult res = engine.step();
        assertFalse(res.hasActivePlans);
        assertTrue(exec.executedBots.isEmpty());
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-gap-price").status);
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-gap-stoch").status);
        assertEquals(2, notif.alerts.size());
        assertEquals("Resume now?", notif.alerts.get(0).body);
        assertEquals("Resume now?", notif.alerts.get(1).body);
    }

    @Test
    public void botRunningExternallyEndsPlanAndAskFirstNeverAutoResumes() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p-ended", "b-run", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p-ask", "b-ask", "BTC_USDT_PERP", clock.now, 90000, Double.NaN, "device", "none", 0, true));
        assertTrue(store.replacePlans(arr.toString()));

        md.statuses.put("b-run", "running");
        md.statuses.put("b-ask", "paused");
        md.prices.put("BTC_USDT_PERP", 91000.0);

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        ResumeWatchEngine.StepResult res = engine.step();

        assertFalse(res.hasActivePlans);
        assertTrue(exec.executedBots.isEmpty());
        assertTrue(store.isTombstoned("p-ended"));
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-ask").status);
        assertEquals(2, notif.alerts.size());
        assertEquals("XRP is running again", notif.alerts.get(0).title);
        assertEquals("Background watch ended.", notif.alerts.get(0).body);
        assertEquals("Resume now?", notif.alerts.get(1).body);
    }

    @Test
    public void maxWaitOutcomesHandleNotifyStayPausedAndResume() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONObject pNotify = pricePlan("p-mw-notify", "b1", "XRP_USDT_PERP", clock.now, 5.0, Double.NaN, "device", "none", 0, false);
        pNotify.getJSONObject("plan").put("maxWait", new JSONObject("{\"ms\":10000,\"outcome\":\"notify\"}"));
        JSONObject pStay = pricePlan("p-mw-stay", "b2", "BTC_USDT_PERP", clock.now, 200000, Double.NaN, "device", "none", 0, false);
        pStay.getJSONObject("plan").put("maxWait", new JSONObject("{\"ms\":10000,\"outcome\":\"stay_paused\"}"));
        JSONObject pRes = pricePlan("p-mw-res", "b3", "ETH_USDT_PERP", clock.now, 9000, Double.NaN, "device", "none", 0, false);
        pRes.getJSONObject("plan").put("maxWait", new JSONObject("{\"ms\":10000,\"outcome\":\"resume\"}"));

        JSONArray arr = new JSONArray();
        arr.put(pNotify);
        arr.put(pStay);
        arr.put(pRes);
        assertTrue(store.replacePlans(arr.toString()));

        md.prices.put("XRP_USDT_PERP", 2.0);
        md.prices.put("BTC_USDT_PERP", 80000.0);
        md.prices.put("ETH_USDT_PERP", 3000.0);

        clock.now = 1_015_000L;
        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        ResumeWatchEngine.StepResult res = engine.step();

        assertFalse(res.hasActivePlans);
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-mw-notify").status);
        assertEquals(ResumePlanStore.STATUS_STOPPED, store.getPlan("p-mw-stay").status);
        assertEquals(ResumePlanStore.STATUS_RESUMED, store.getPlan("p-mw-res").status);
        assertEquals(Arrays.asList("b3"), exec.executedBots);
    }

    @Test
    public void missingCredentialsAndAuthErrorsFailAndNotifyOnce() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p2", "b2", "BTC_USDT_PERP", clock.now, 90000, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine noKeyEngine = new ResumeWatchEngine(store, md, exec, () -> false, clock, notif);
        ResumeWatchEngine.StepResult r1 = noKeyEngine.step();
        assertFalse(r1.hasActivePlans);
        assertEquals(ResumePlanStore.STATUS_FAILED, store.getPlan("p1").status);
        assertEquals(ResumePlanStore.STATUS_FAILED, store.getPlan("p2").status);
        assertEquals(1, notif.alerts.size());

        // Permission error during executor also marks failed and notifies once.
        JSONArray arr2 = new JSONArray();
        arr2.put(pricePlan("p3", "b3", "ETH_USDT_PERP", clock.now, 3000, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr2.toString()));
        md.prices.put("ETH_USDT_PERP", 3100.0);
        exec.nextOutcome = ResumeExecutor.Outcome.failed("No bot control", "PERMISSION_DENIED", 403, 1);

        FakeNotifier notif2 = new FakeNotifier();
        ResumeWatchEngine permEngine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif2);
        permEngine.step();
        assertEquals(ResumePlanStore.STATUS_FAILED, store.getPlan("p3").status);
        assertEquals(1, notif2.alerts.size());
    }

    @Test
    public void clearedPlanBeforeClaimNeverExecutes() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        // Simulate the user clearing the plan while ticker price is being fetched.
        ResumeWatchEngine.MarketData clearingMarket = new ResumeWatchEngine.MarketData() {
            @Override
            public Double lastPrice(String symbol) {
                store.replacePlans("[]");
                return 2.60;
            }

            @Override
            public List<ResumeRules.Candle> klines(String symbol, String timeframe, int limit, long now) {
                return null;
            }

            @Override
            public String botStatus(String botId) {
                return "paused";
            }
        };

        ResumeWatchEngine engine = new ResumeWatchEngine(store, clearingMarket, exec, () -> true, clock, notif);
        ResumeWatchEngine.StepResult res = engine.step();
        assertFalse(res.hasActivePlans);
        assertTrue(exec.executedBots.isEmpty());
        assertTrue(notif.alerts.isEmpty());
    }

    @Test
    public void unconfirmedOutcomeMentionsCheckBotInPionexAndFormatsOngoingSummary() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p1", "b1", "XRP_USDT_PERP", clock.now, 2.50, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        ResumeWatchEngine.OngoingSummary sum = ResumeWatchEngine.formatOngoingSummary(store.listPlans());
        assertNotNull(sum);
        assertEquals("Watching XRP", sum.title);
        assertTrue(sum.body.contains("2.5"));

        md.prices.put("XRP_USDT_PERP", 2.60);
        exec.nextOutcome = ResumeExecutor.Outcome.unconfirmed("Timed out confirming.", 1);

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        engine.step();
        assertEquals(ResumePlanStore.STATUS_FAILED, store.getPlan("p1").status);
        assertEquals(ResumePlanStore.KIND_UNCONFIRMED, store.listOutcomes().get(0).kind);
        assertTrue(store.listOutcomes().get(0).reason.contains("Check the bot in Pionex"));
        assertEquals(1, notif.alerts.size());
        assertTrue(notif.alerts.get(0).body.contains("Check the bot in Pionex"));
    }

    @Test
    public void cachedFormingStochCandleNeverFiresAfterBoundaryUntilFreshFetch() throws Exception {
        // Boundary at 10_800_000 (5m candle openTime=10_500_000 closes at 10_800_000, settles at 10_803_000).
        // Case 1: forming candle 10 s before boundary would fire; 1 s after boundary uses cache -> no resume;
        // fresh fetch at +3 s with final close that doesn't fire -> still no resume.
        FakeStorage storage1 = new FakeStorage();
        FakeClock clock1 = new FakeClock(10_790_000L);
        ResumePlanStore store1 = new ResumePlanStore(storage1, clock1);
        FakeMarketData md1 = new FakeMarketData();
        FakeExecutor exec1 = new FakeExecutor();
        FakeNotifier notif1 = new FakeNotifier();

        JSONArray arr1 = new JSONArray();
        arr1.put(stochPlan("p-stoch-nofire", "b1", "XRP_USDT_PERP", clock1.now,
            Arrays.asList("5m"), 1, "candle_close", "k_cross_up_out_of_os"));
        assertTrue(store1.replacePlans(arr1.toString()));

        // Forming candle 10_500_000 has close=95 (K=100, would cross up out of OS if counted as closed).
        md1.setKlines("XRP_USDT_PERP", "5m", stochCandles(10_500_000L, 300_000L, true));
        ResumeWatchEngine engine1 = new ResumeWatchEngine(store1, md1, exec1, () -> true, clock1, notif1);

        // Fetch 10 s before boundary: forming candle is stamped closed=false -> baseline from 10_200_000 only.
        engine1.step();
        assertEquals(1, md1.klineCalls);
        assertTrue(exec1.executedBots.isEmpty());

        // Step 1 s after boundary: no fresh fetch yet; cached forming candle must NOT count as closed.
        clock1.now = 10_801_000L;
        engine1.step();
        assertEquals(1, md1.klineCalls);
        assertTrue(exec1.executedBots.isEmpty());
        assertEquals(ResumePlanStore.STATUS_WATCHING, store1.getPlan("p-stoch-nofire").status);

        // Also verify a cached forming candle whose window ended is neither closed nor live.
        List<ResumeRules.Candle> formingExpired = new ArrayList<>(stochCandles(10_500_000L, 300_000L, true));
        ResumeRules.Candle lastBar = formingExpired.get(formingExpired.size() - 1);
        formingExpired.set(formingExpired.size() - 1,
            new ResumeRules.Candle(lastBar.openTime, lastBar.high, lastBar.low, lastBar.close, false));
        ResumePlanStore.StochSettings ss = new ResumePlanStore.StochSettings(2, 2, 1, 1);
        assertNotNull(ResumeWatchEngine.latestLiveReading(formingExpired, "5m", 300_000L, ss, 10_790_000L));
        assertNull(ResumeWatchEngine.latestLiveReading(formingExpired, "5m", 300_000L, ss, 10_801_000L));
        assertEquals(10_200_000L, ResumeWatchEngine.latestClosedReading(formingExpired, "5m", ss).openTime);

        // Fresh fetch 3 s after boundary with final close=65 (still oversold, K=0) -> no resume.
        clock1.now = 10_803_000L;
        List<ResumeRules.Candle> nonFiringFinal = new ArrayList<>(stochCandles(10_200_000L, 300_000L, false));
        nonFiringFinal.add(new ResumeRules.Candle(10_500_000L, 65.0, 65.0, 65.0, true));
        md1.setKlines("XRP_USDT_PERP", "5m", nonFiringFinal);
        engine1.step();
        assertEquals(2, md1.klineCalls);
        assertTrue(exec1.executedBots.isEmpty());
        assertEquals(ResumePlanStore.STATUS_WATCHING, store1.getPlan("p-stoch-nofire").status);

        // Case 2: fresh fetch 3 s after boundary with final close that DOES fire -> resumes.
        FakeStorage storage2 = new FakeStorage();
        FakeClock clock2 = new FakeClock(10_790_000L);
        ResumePlanStore store2 = new ResumePlanStore(storage2, clock2);
        FakeMarketData md2 = new FakeMarketData();
        FakeExecutor exec2 = new FakeExecutor();
        FakeNotifier notif2 = new FakeNotifier();

        JSONArray arr2 = new JSONArray();
        arr2.put(stochPlan("p-stoch-fire", "b2", "XRP_USDT_PERP", clock2.now,
            Arrays.asList("5m"), 1, "candle_close", "k_cross_up_out_of_os"));
        assertTrue(store2.replacePlans(arr2.toString()));

        md2.setKlines("XRP_USDT_PERP", "5m", stochCandles(10_500_000L, 300_000L, true));
        ResumeWatchEngine engine2 = new ResumeWatchEngine(store2, md2, exec2, () -> true, clock2, notif2);

        engine2.step();
        assertTrue(exec2.executedBots.isEmpty());

        clock2.now = 10_801_000L;
        engine2.step();
        assertEquals(1, md2.klineCalls);
        assertTrue(exec2.executedBots.isEmpty());

        clock2.now = 10_803_000L;
        ResumeWatchEngine.StepResult fired = engine2.step();
        assertEquals(2, md2.klineCalls);
        assertFalse(fired.hasActivePlans);
        assertEquals(Arrays.asList("b2"), exec2.executedBots);
    }

    @Test
    public void cachedForming1mCandleNeverFiresAfterBoundaryUntilFreshFetch() throws Exception {
        // Armed at 605_000; 1m candle openTime=600_000 closes at 660_000 and settles at 663_000.
        // Case 1: forming close above 2.50 at 650_000; 1 s after boundary (661_000) -> no resume;
        // fresh fetch at 663_000 with final close below 2.50 -> no resume.
        FakeStorage storage1 = new FakeStorage();
        FakeClock clock1 = new FakeClock(605_000L);
        ResumePlanStore store1 = new ResumePlanStore(storage1, clock1);
        FakeMarketData md1 = new FakeMarketData();
        FakeExecutor exec1 = new FakeExecutor();
        FakeNotifier notif1 = new FakeNotifier();

        JSONArray arr1 = new JSONArray();
        arr1.put(pricePlan("p-1m-nofire", "b1", "XRP_USDT_PERP", clock1.now,
            2.50, Double.NaN, "device", "candle_close_1m", 0, false));
        assertTrue(store1.replacePlans(arr1.toString()));

        clock1.now = 650_000L;
        md1.prices.put("XRP_USDT_PERP", 2.55);
        md1.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(540_000L, 2.45, 2.35, 2.40, true),
            new ResumeRules.Candle(600_000L, 2.60, 2.40, 2.55, false)
        ));
        ResumeWatchEngine engine1 = new ResumeWatchEngine(store1, md1, exec1, () -> true, clock1, notif1);
        engine1.step();
        assertEquals(1, md1.klineCalls);
        assertTrue(exec1.executedBots.isEmpty());

        clock1.now = 661_000L;
        engine1.step();
        assertEquals(1, md1.klineCalls);
        assertTrue(exec1.executedBots.isEmpty());

        clock1.now = 663_000L;
        md1.prices.put("XRP_USDT_PERP", 2.45);
        md1.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(540_000L, 2.45, 2.35, 2.40, true),
            new ResumeRules.Candle(600_000L, 2.60, 2.40, 2.45, true)
        ));
        engine1.step();
        assertEquals(2, md1.klineCalls);
        assertTrue(exec1.executedBots.isEmpty());

        // Case 2: fresh fetch at 663_000 with final close >= 2.50 -> resumes.
        FakeStorage storage2 = new FakeStorage();
        FakeClock clock2 = new FakeClock(605_000L);
        ResumePlanStore store2 = new ResumePlanStore(storage2, clock2);
        FakeMarketData md2 = new FakeMarketData();
        FakeExecutor exec2 = new FakeExecutor();
        FakeNotifier notif2 = new FakeNotifier();

        JSONArray arr2 = new JSONArray();
        arr2.put(pricePlan("p-1m-fire", "b2", "XRP_USDT_PERP", clock2.now,
            2.50, Double.NaN, "device", "candle_close_1m", 0, false));
        assertTrue(store2.replacePlans(arr2.toString()));

        clock2.now = 650_000L;
        md2.prices.put("XRP_USDT_PERP", 2.55);
        md2.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(540_000L, 2.45, 2.35, 2.40, true),
            new ResumeRules.Candle(600_000L, 2.60, 2.40, 2.55, false)
        ));
        ResumeWatchEngine engine2 = new ResumeWatchEngine(store2, md2, exec2, () -> true, clock2, notif2);
        engine2.step();
        assertTrue(exec2.executedBots.isEmpty());

        clock2.now = 661_000L;
        engine2.step();
        assertEquals(1, md2.klineCalls);
        assertTrue(exec2.executedBots.isEmpty());

        clock2.now = 663_000L;
        md2.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(540_000L, 2.45, 2.35, 2.40, true),
            new ResumeRules.Candle(600_000L, 2.60, 2.40, 2.55, true)
        ));
        ResumeWatchEngine.StepResult fired = engine2.step();
        assertEquals(2, md2.klineCalls);
        assertFalse(fired.hasActivePlans);
        assertEquals(Arrays.asList("b2"), exec2.executedBots);
    }

    @Test
    public void missingMarketInputSkipsEvaluationWhileFailedBotStatusDoesNotBlock() throws Exception {
        FakeStorage storage = new FakeStorage();
        // Arm 50 s before the 5m boundary at 11_100_000 so the next candle closes without a > 90 s gap.
        FakeClock clock = new FakeClock(11_050_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONObject andPlan = new JSONObject();
        andPlan.put("combine", "stoch_and_price");
        andPlan.put("minPauseMs", 0L);
        andPlan.put("askFirst", false);
        JSONObject price = new JSONObject();
        price.put("up", 2.50);
        price.put("executor", "device");
        price.put("antiWick", new JSONObject("{\"mode\":\"none\"}"));
        andPlan.put("price", price);
        JSONObject stoch = new JSONObject();
        stoch.put("timeframes", new JSONArray(Arrays.asList("5m")));
        stoch.put("required", 1);
        stoch.put("evaluate", "candle_close");
        stoch.put("condition", new JSONObject("{\"kind\":\"k_cross_up_out_of_os\"}"));
        andPlan.put("stoch", stoch);

        JSONArray arr = new JSONArray();
        arr.put(baseEntry("p-and", "b1", "XRP_USDT_PERP", clock.now, clock.now, andPlan));
        assertTrue(store.replacePlans(arr.toString()));

        // Pass 1: price >= 2.50 (satisfied), Stoch at baseline K=0 (not satisfied).
        md.prices.put("XRP_USDT_PERP", 2.60);
        md.setKlines("XRP_USDT_PERP", "5m", stochCandles(10_500_000L, 300_000L, false));
        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        engine.step();
        assertTrue(exec.executedBots.isEmpty());

        // Pass 2 (+53 s, after 11_100_000 close): ticker price fails while Stoch bounces to K=100.
        // Must NOT evaluate or resume from stale price + fresh Stoch.
        clock.now = 11_103_000L;
        md.priceErrors.put("XRP_USDT_PERP", new SocketTimeoutException("ticker timeout"));
        md.setKlines("XRP_USDT_PERP", "5m", stochCandles(10_800_000L, 300_000L, true));
        engine.step();
        assertTrue(exec.executedBots.isEmpty());
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p-and").status);

        // Pass 3: ticker recovers below 2.50 -> price is false, so still no resume.
        clock.now = 11_108_000L;
        md.priceErrors.remove("XRP_USDT_PERP");
        md.prices.put("XRP_USDT_PERP", 2.30);
        engine.step();
        assertTrue(exec.executedBots.isEmpty());

        // Separate plan where only botStatus fails (market inputs are fresh): evaluation must NOT be blocked.
        JSONArray arr2 = new JSONArray();
        arr2.put(pricePlan("p-status-err", "b2", "BTC_USDT_PERP", clock.now,
            90000.0, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr2.toString()));
        md.statusErrors.put("b2", new SocketTimeoutException("status timeout"));
        md.prices.put("BTC_USDT_PERP", 91000.0);

        engine.step();
        assertEquals(Arrays.asList("b2"), exec.executedBots);
        assertTrue(store.isTombstoned("p-status-err"));
    }

    @Test
    public void ipNotWhitelistedNotifiesOnceKeepsRetryingAndGapRuleAsks() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p-ip", "b1", "XRP_USDT_PERP", clock.now,
            2.50, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        md.statusErrors.put("b1", new ResumeClient.ApiException("IP_NOT_WHITELISTED", "IP blocked", 403));
        md.prices.put("XRP_USDT_PERP", 2.10);

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);

        // Pass 1: treated like a network error, notifies once, does NOT fail the plan.
        clock.now = 1_005_000L;
        ResumeWatchEngine.StepResult r1 = engine.step();
        assertTrue(r1.hasActivePlans);
        assertTrue(r1.hadNetworkError);
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p-ip").status);
        assertEquals(1, notif.alerts.size());
        assertEquals(1_000_000L, store.getPlan("p-ip").lastWatchedAt);

        // Pass 2: keeps retrying status without sending a duplicate notification.
        clock.now = 1_035_000L;
        ResumeWatchEngine.StepResult r2 = engine.step();
        assertTrue(r2.hasActivePlans);
        assertTrue(r2.hadNetworkError);
        assertEquals(2, md.statusCalls);
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p-ip").status);
        assertEquals(1, notif.alerts.size());

        // Pass 3 (> 90 s since lastWatchedAt): gap rule runs and asks instead of resuming late.
        clock.now = 1_095_000L;
        md.setKlines("XRP_USDT_PERP", "1m", Arrays.asList(
            new ResumeRules.Candle(1_020_000L, 2.55, 2.05, 2.10, true)
        ));
        ResumeWatchEngine.StepResult r3 = engine.step();
        assertFalse(r3.hasActivePlans);
        assertTrue(exec.executedBots.isEmpty());
        assertEquals(ResumePlanStore.STATUS_ASKING, store.getPlan("p-ip").status);
        assertEquals(2, notif.alerts.size());
        assertEquals("Resume now?", notif.alerts.get(1).body);
    }

    @Test
    public void periodicStatusRunningAndCanceledSendAlertNotifications() throws Exception {
        FakeStorage storage = new FakeStorage();
        FakeClock clock = new FakeClock(1_000_000L);
        ResumePlanStore store = new ResumePlanStore(storage, clock);
        FakeMarketData md = new FakeMarketData();
        FakeExecutor exec = new FakeExecutor();
        FakeNotifier notif = new FakeNotifier();

        JSONArray arr = new JSONArray();
        arr.put(pricePlan("p-run", "b-run", "XRP_USDT_PERP", clock.now,
            2.50, Double.NaN, "device", "none", 0, false));
        arr.put(pricePlan("p-cancel", "b-cancel", "BTC_USDT_PERP", clock.now,
            90000.0, Double.NaN, "device", "none", 0, false));
        assertTrue(store.replacePlans(arr.toString()));

        md.statuses.put("b-run", "running");
        md.statuses.put("b-cancel", "canceled");

        ResumeWatchEngine engine = new ResumeWatchEngine(store, md, exec, () -> true, clock, notif);
        ResumeWatchEngine.StepResult res = engine.step();

        assertFalse(res.hasActivePlans);
        assertTrue(exec.executedBots.isEmpty());
        assertTrue(store.isTombstoned("p-run"));
        assertTrue(store.isTombstoned("p-cancel"));
        assertEquals(2, notif.alerts.size());
        assertEquals("XRP is running again", notif.alerts.get(0).title);
        assertEquals("Background watch ended.", notif.alerts.get(0).body);
        assertEquals("BTC was canceled", notif.alerts.get(1).title);
        assertEquals("Background watch ended.", notif.alerts.get(1).body);
    }
}
