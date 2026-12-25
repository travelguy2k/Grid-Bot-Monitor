package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** Unit tests for ResumePlanStore concurrency, tombstones, sync merging, outcomes, and persistence. */
public class ResumePlanStoreTest {

    private static final class MemoryStorage implements ResumePlanStore.Storage {
        volatile String data;
        volatile boolean allowPut = true;

        @Override
        public String get() {
            return data;
        }

        @Override
        public boolean put(String value) {
            if (!allowPut) return false;
            data = value;
            return true;
        }
    }

    private static JSONObject sampleEntry(String planId, String botId, String symbol, int rsiLength) throws Exception {
        JSONObject plan = new JSONObject();
        plan.put("id", planId);
        plan.put("botId", botId);
        plan.put("symbol", symbol);
        plan.put("createdAt", 1000L);
        plan.put("combine", "stoch_only");
        plan.put("minPauseMs", 0L);
        plan.put("askFirst", false);
        JSONObject stoch = new JSONObject();
        stoch.put("timeframes", new JSONArray(Arrays.asList("5m")));
        stoch.put("required", 1);
        stoch.put("evaluate", "candle_close");
        JSONObject cond = new JSONObject();
        cond.put("kind", "k_cross_up_out_of_os");
        stoch.put("condition", cond);
        plan.put("stoch", stoch);

        JSONObject entry = new JSONObject();
        entry.put("planId", planId);
        entry.put("botId", botId);
        entry.put("symbol", symbol);
        entry.put("shortName", symbol.split("_")[0]);
        entry.put("plan", plan);
        entry.put("pausedAt", 2000L);
        JSONObject ss = new JSONObject();
        ss.put("rsiLength", rsiLength);
        ss.put("stochLength", 14);
        ss.put("kSmoothing", 3);
        ss.put("dSmoothing", 3);
        entry.put("stochSettings", ss);
        JSONObject lv = new JSONObject();
        lv.put("overbought", 80);
        lv.put("oversold", 20);
        entry.put("levels", lv);
        entry.put("coinMargined", false);
        return entry;
    }

    @Test
    public void claimSucceedsExactlyOnceUnderManyThreads() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        ResumePlanStore store = new ResumePlanStore(storage, () -> 5000L);
        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("plan-race", "b1", "XRP_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        int threads = 24;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch go = new CountDownLatch(1);
        AtomicInteger wins = new AtomicInteger(0);
        List<Future<String>> futures = new ArrayList<>();

        for (int i = 0; i < threads; i++) {
            final String owner = "worker-" + i;
            // Use separate store instances sharing the same Storage to test the static process-wide lock.
            final ResumePlanStore perThreadStore = new ResumePlanStore(storage, () -> 5000L);
            futures.add(pool.submit(() -> {
                ready.countDown();
                go.await(5, TimeUnit.SECONDS);
                if (perThreadStore.claim("plan-race", owner)) {
                    wins.incrementAndGet();
                    return owner;
                }
                return null;
            }));
        }

        assertTrue(ready.await(5, TimeUnit.SECONDS));
        go.countDown();
        String winner = null;
        for (Future<String> f : futures) {
            String w = f.get(5, TimeUnit.SECONDS);
            if (w != null) winner = w;
        }
        pool.shutdownNow();

        assertEquals(1, wins.get());
        assertNotNull(winner);
        ResumePlanStore.StoredPlan saved = store.getPlan("plan-race");
        assertEquals(ResumePlanStore.STATUS_FIRING, saved.status);
        assertEquals(winner, saved.claimOwner);
    }

    @Test
    public void tombstonesIgnoreReSyncBlockClaimAndRespectCap() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        ResumePlanStore store = new ResumePlanStore(storage, () -> 10_000L);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p-resumed", "b1", "XRP_USDT_PERP", 14));
        arr.put(sampleEntry("p-ended", "b2", "BTC_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        assertTrue(store.claim("p-resumed", "service"));
        assertTrue(store.finish("p-resumed", ResumePlanStore.KIND_RESUMED, "Stoch RSI condition met", 2.49));
        assertTrue(store.finish("p-ended", ResumePlanStore.KIND_ENDED, "Bot is already running", Double.NaN));

        assertTrue(store.isTombstoned("p-resumed"));
        assertTrue(store.isTombstoned("p-ended"));
        assertFalse(store.claim("p-resumed", "app"));
        assertFalse(store.claim("p-ended", "app"));
        assertFalse(store.hasActivePlans());

        // App sync sending those old ids again must ignore them.
        assertTrue(store.replacePlans(arr.toString()));
        assertTrue(store.listPlans().isEmpty());

        // Tombstone cap (200) drops the oldest entries.
        for (int i = 0; i < ResumePlanStore.MAX_TOMBSTONES + 5; i++) {
            String pid = "cap-" + i;
            JSONArray one = new JSONArray();
            one.put(sampleEntry(pid, "b1", "XRP_USDT_PERP", 14));
            assertTrue(store.replacePlans(one.toString()));
            assertTrue(store.finish(pid, ResumePlanStore.KIND_RESUMED, "ok", 2.5));
        }
        assertEquals(ResumePlanStore.MAX_TOMBSTONES, store.listTombstones().size());
        assertFalse(store.isTombstoned("p-resumed"));
        assertTrue(store.isTombstoned("cap-" + (ResumePlanStore.MAX_TOMBSTONES + 4)));
    }

    @Test
    public void replacePlansKeepsRuntimeStateAndFiringPlansAndDropsMissingNonFiring() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        ResumePlanStore store = new ResumePlanStore(storage, () -> 20_000L);

        JSONArray initial = new JSONArray();
        initial.put(sampleEntry("p-keep", "b1", "XRP_USDT_PERP", 14));
        initial.put(sampleEntry("p-firing", "b2", "BTC_USDT_PERP", 14));
        initial.put(sampleEntry("p-drop", "b3", "ETH_USDT_PERP", 14));
        assertTrue(store.replacePlans(initial.toString()));

        // Mutate runtime state on p-keep and claim p-firing.
        JSONObject tracker = new JSONObject("{\"state\":\"waiting_for_setup\",\"prev\":{},\"met\":{},\"levelBlocked\":{\"5m\":true}}");
        assertTrue(store.updateRuntime("p-keep", tracker, 35_000L));
        assertTrue(store.finish("p-keep", ResumePlanStore.KIND_ASKING, "price crossed", 2.51));
        assertTrue(store.claim("p-firing", "service"));

        // App sends replacement with p-keep (updated rsiLength=21) and p-new, omitting p-firing and p-drop.
        JSONObject wrapper = new JSONObject();
        JSONArray next = new JSONArray();
        next.put(sampleEntry("p-keep", "b1", "XRP_USDT_PERP", 21));
        next.put(sampleEntry("p-new", "b4", "SOL_USDT_PERP", 14));
        wrapper.put("plans", next);
        assertTrue(store.replacePlans(wrapper.toString()));

        // p-keep retained runtime state and refreshed stochSettings.
        ResumePlanStore.StoredPlan kept = store.getPlan("p-keep");
        assertNotNull(kept);
        assertEquals(ResumePlanStore.STATUS_ASKING, kept.status);
        assertEquals("price crossed", kept.note);
        assertEquals(35_000L, kept.lastWatchedAt);
        assertEquals("waiting_for_setup", kept.trackerState.getString("state"));
        assertEquals(21, kept.stochSettings.rsiLength);

        // p-firing was preserved even though omitted from replacePlans.
        ResumePlanStore.StoredPlan firing = store.getPlan("p-firing");
        assertNotNull(firing);
        assertEquals(ResumePlanStore.STATUS_FIRING, firing.status);
        assertEquals("service", firing.claimOwner);

        // p-drop was removed and p-new was added.
        assertNull(store.getPlan("p-drop"));
        ResumePlanStore.StoredPlan added = store.getPlan("p-new");
        assertNotNull(added);
        assertEquals(ResumePlanStore.STATUS_WATCHING, added.status);
        assertEquals(20_000L, added.lastWatchedAt);
    }

    @Test
    public void outcomesRecordedAcknowledgedAndCappedAt100() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        long[] clock = {1_000L};
        ResumePlanStore store = new ResumePlanStore(storage, () -> clock[0] += 100L);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p1", "b1", "XRP_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        assertTrue(store.finish("p1", ResumePlanStore.KIND_FAILED, "Margin too low", 2.48));
        assertTrue(store.finish("p1", ResumePlanStore.KIND_ASKING, "Resume now?", Double.NaN));

        List<ResumePlanStore.OutcomeRecord> outs = store.listOutcomes();
        assertEquals(2, outs.size());
        assertEquals(ResumePlanStore.KIND_FAILED, outs.get(0).kind);
        assertEquals(2.48, outs.get(0).price, 1e-9);
        assertEquals(ResumePlanStore.KIND_ASKING, outs.get(1).kind);
        assertTrue(Double.isNaN(outs.get(1).price));

        // readStateJson includes both plans and outcomes plus serviceRunning flag.
        JSONObject state = new JSONObject(store.readStateJson(true));
        assertTrue(state.getBoolean("serviceRunning"));
        assertEquals(1, state.getJSONArray("plans").length());
        assertEquals(2, state.getJSONArray("outcomes").length());

        // Ack first outcome only.
        assertTrue(store.ackOutcomes(Collections.singletonList(outs.get(0).id)));
        List<ResumePlanStore.OutcomeRecord> remaining = store.listOutcomes();
        assertEquals(1, remaining.size());
        assertEquals(outs.get(1).id, remaining.get(0).id);

        // Cap at 100 outcomes.
        for (int i = 0; i < ResumePlanStore.MAX_OUTCOMES + 10; i++) {
            assertTrue(store.finish("p1", ResumePlanStore.KIND_FAILED, "err-" + i, 2.5));
        }
        List<ResumePlanStore.OutcomeRecord> capped = store.listOutcomes();
        assertEquals(ResumePlanStore.MAX_OUTCOMES, capped.size());
        assertEquals("err-" + (ResumePlanStore.MAX_OUTCOMES + 9), capped.get(capped.size() - 1).reason);
    }

    @Test
    public void putFailureDeniesClaimWithoutMutatingState() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        ResumePlanStore store = new ResumePlanStore(storage, () -> 5000L);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p1", "b1", "XRP_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        storage.allowPut = false;
        assertFalse(store.claim("p1", "service"));

        storage.allowPut = true;
        ResumePlanStore.StoredPlan p = store.getPlan("p1");
        assertEquals(ResumePlanStore.STATUS_WATCHING, p.status);
        assertNull(p.claimOwner);

        // Once storage recovers, claiming succeeds.
        assertTrue(store.claim("p1", "service"));
    }

    @Test
    public void reloadsAllStateCleanlyFromStorage() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        ResumePlanStore writer = new ResumePlanStore(storage, () -> 50_000L);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p-watch", "b1", "XRP_USDT_PERP", 14));
        arr.put(sampleEntry("p-fire", "b2", "BTC_USDT_PERP", 14));
        arr.put(sampleEntry("p-done", "b3", "ETH_USDT_PERP", 14));
        assertTrue(writer.replacePlans(arr.toString()));

        ResumeRules.StochTriggerConfig cfg = writer.getPlan("p-watch").plan.stoch;
        ResumeRules.Levels lv = writer.getPlan("p-watch").levels;
        ResumeRules.StochConditionTracker tracker = new ResumeRules.StochConditionTracker(cfg, lv);
        assertFalse(tracker.observe(new ResumeRules.StochObservation("5m", 15.0, 50.0, 1000L, true)));
        assertTrue(writer.updateRuntime("p-watch", tracker.toJson(), 60_000L));
        assertTrue(writer.claim("p-fire", "service"));
        assertTrue(writer.finish("p-done", ResumePlanStore.KIND_RESUMED, "timer ended", 3000.0));

        // Fresh store instance reading only from persisted storage string.
        ResumePlanStore reader = new ResumePlanStore(storage, () -> 70_000L);
        assertTrue(reader.hasActivePlans());
        assertEquals(1, reader.listFiringByOwner("service").size());
        assertEquals("p-fire", reader.listFiringByOwner("service").get(0).planId);
        assertTrue(reader.isTombstoned("p-done"));
        assertEquals(1, reader.listOutcomes().size());
        assertEquals(3000.0, reader.listOutcomes().get(0).price, 1e-9);

        ResumePlanStore.StoredPlan reloaded = reader.getPlan("p-watch");
        assertNotNull(reloaded);
        assertEquals(60_000L, reloaded.lastWatchedAt);
        ResumeRules.StochConditionTracker restored =
            ResumeRules.StochConditionTracker.fromJson(reloaded.plan.stoch, reloaded.levels, reloaded.trackerState);
        // Next candle crossing above 20 should immediately fire using the persisted baseline of k=15.
        assertTrue(restored.observe(new ResumeRules.StochObservation("5m", 25.0, 50.0, 301_000L, true)));
        assertEquals("fired", restored.armState());
    }

    @Test
    public void claimStoresClaimedAtAndFirstFiredAtAndReleaseKeepsFirstFiredAt() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        long[] now = {10_000L};
        ResumePlanStore store = new ResumePlanStore(storage, () -> now[0]);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p1", "b1", "XRP_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        // Release on a non-firing plan is a no-op returning false.
        assertFalse(store.release("p1"));
        assertFalse(store.release("missing"));

        // First claim records both claimedAt and firstFiredAt.
        now[0] = 20_000L;
        assertEquals(ResumePlanStore.CLAIM_GRANTED, store.claimDetailed("p1", "service"));
        ResumePlanStore.StoredPlan claimed = store.getPlan("p1");
        assertEquals(ResumePlanStore.STATUS_FIRING, claimed.status);
        assertEquals("service", claimed.claimOwner);
        assertEquals(20_000L, claimed.claimedAt);
        assertEquals(20_000L, claimed.firstFiredAt);

        // Release returns plan to watching, clears owner and claimedAt, and preserves firstFiredAt.
        now[0] = 25_000L;
        assertTrue(store.release("p1"));
        ResumePlanStore reader = new ResumePlanStore(storage, () -> now[0]);
        ResumePlanStore.StoredPlan released = reader.getPlan("p1");
        assertEquals(ResumePlanStore.STATUS_WATCHING, released.status);
        assertNull(released.claimOwner);
        assertEquals(0L, released.claimedAt);
        assertEquals(20_000L, released.firstFiredAt);

        // replacePlans preserves firstFiredAt across app sync.
        assertTrue(store.replacePlans(arr.toString()));
        assertEquals(20_000L, store.getPlan("p1").firstFiredAt);

        // Second claim updates claimedAt while keeping the original firstFiredAt.
        now[0] = 40_000L;
        assertTrue(store.claim("p1", "service"));
        ResumePlanStore.StoredPlan reclaimed = reader.getPlan("p1");
        assertEquals(ResumePlanStore.STATUS_FIRING, reclaimed.status);
        assertEquals(40_000L, reclaimed.claimedAt);
        assertEquals(20_000L, reclaimed.firstFiredAt);

        // Finish clears claimedAt.
        assertTrue(store.finish("p1", ResumePlanStore.KIND_RESUMED, "ok", 2.5));
        assertEquals(0L, store.getPlan("p1").claimedAt);
        assertEquals(20_000L, store.getPlan("p1").firstFiredAt);
    }

    @Test
    public void listFiringOlderThanFiltersByOwnerAndAge() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        long[] now = {10_000L};
        ResumePlanStore store = new ResumePlanStore(storage, () -> now[0]);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p-svc-old", "b1", "XRP_USDT_PERP", 14));
        arr.put(sampleEntry("p-app-old", "b2", "BTC_USDT_PERP", 14));
        arr.put(sampleEntry("p-svc-new", "b3", "ETH_USDT_PERP", 14));
        arr.put(sampleEntry("p-watch", "b4", "SOL_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        now[0] = 10_000L;
        assertTrue(store.claim("p-svc-old", "service"));
        now[0] = 15_000L;
        assertTrue(store.claim("p-app-old", "app"));
        now[0] = 55_000L;
        assertTrue(store.claim("p-svc-new", "service"));

        now[0] = 70_000L;
        // Age threshold 60_000: only p-svc-old (age 60_000) qualifies.
        List<ResumePlanStore.StoredPlan> at60 = store.listFiringOlderThan(null, 60_000L);
        assertEquals(1, at60.size());
        assertEquals("p-svc-old", at60.get(0).planId);

        // Age threshold 50_000 with null owner matches both p-svc-old (60_000) and p-app-old (55_000).
        List<ResumePlanStore.StoredPlan> anyAt50 = store.listFiringOlderThan(null, 50_000L);
        assertEquals(2, anyAt50.size());
        assertEquals("p-svc-old", anyAt50.get(0).planId);
        assertEquals("p-app-old", anyAt50.get(1).planId);

        // Filtering by owner restricts to that owner.
        List<ResumePlanStore.StoredPlan> svcAt50 = store.listFiringOlderThan("service", 50_000L);
        assertEquals(1, svcAt50.size());
        assertEquals("p-svc-old", svcAt50.get(0).planId);

        List<ResumePlanStore.StoredPlan> appAt50 = store.listFiringOlderThan("app", 50_000L);
        assertEquals(1, appAt50.size());
        assertEquals("p-app-old", appAt50.get(0).planId);

        assertTrue(store.listFiringOlderThan("other", 0L).isEmpty());

        // Legacy firing entry missing claimedAt (0) is treated as stale.
        JSONObject raw = new JSONObject(storage.get());
        JSONArray plans = raw.getJSONArray("plans");
        for (int i = 0; i < plans.length(); i++) {
            JSONObject po = plans.getJSONObject(i);
            if ("p-svc-new".equals(po.getString("planId"))) {
                po.remove("claimedAt");
            }
        }
        storage.put(raw.toString());
        List<ResumePlanStore.StoredPlan> withLegacy = store.listFiringOlderThan("service", 60_000L);
        assertEquals(2, withLegacy.size());
    }

    @Test
    public void claimDetailedReturnsAllFiveStatuses() throws Exception {
        MemoryStorage storage = new MemoryStorage();
        ResumePlanStore store = new ResumePlanStore(storage, () -> 10_000L);

        JSONArray arr = new JSONArray();
        arr.put(sampleEntry("p-live", "b1", "XRP_USDT_PERP", 14));
        arr.put(sampleEntry("p-done", "b2", "BTC_USDT_PERP", 14));
        arr.put(sampleEntry("p-ended", "b3", "ETH_USDT_PERP", 14));
        assertTrue(store.replacePlans(arr.toString()));

        // Unknown plans.
        assertEquals("unknown", store.claimDetailed("does-not-exist", "app"));
        assertEquals("unknown", store.claimDetailed(null, "app"));
        assertEquals("unknown", store.claimDetailed("", "app"));

        // Invalid owner / put failure => "error".
        assertEquals("error", store.claimDetailed("p-live", ""));
        storage.allowPut = false;
        assertEquals("error", store.claimDetailed("p-live", "service"));
        storage.allowPut = true;
        assertEquals(ResumePlanStore.STATUS_WATCHING, store.getPlan("p-live").status);
        assertEquals(0L, store.getPlan("p-live").claimedAt);
        assertEquals(0L, store.getPlan("p-live").firstFiredAt);

        // First claim => "granted", second claim while firing => "firing".
        assertEquals("granted", store.claimDetailed("p-live", "service"));
        assertEquals("firing", store.claimDetailed("p-live", "app"));
        assertEquals("firing", store.claimDetailed("p-live", "service"));

        // Tombstoned via resumed or ended => "finished" even after removed from plans.
        assertTrue(store.finish("p-done", ResumePlanStore.KIND_RESUMED, "done", 2.5));
        assertTrue(store.finish("p-ended", ResumePlanStore.KIND_ENDED, "already running", Double.NaN));
        assertEquals("finished", store.claimDetailed("p-done", "app"));
        assertEquals("finished", store.claimDetailed("p-ended", "app"));

        assertTrue(store.replacePlans("[]"));
        assertEquals("finished", store.claimDetailed("p-done", "app"));
        assertEquals("finished", store.claimDetailed("p-ended", "app"));

        // Status "resumed" without a tombstone still reports "finished".
        JSONObject raw = new JSONObject(storage.get());
        JSONObject resumedEntry = sampleEntry("p-resumed-no-tomb", "b4", "SOL_USDT_PERP", 14);
        resumedEntry.put("status", ResumePlanStore.STATUS_RESUMED);
        raw.getJSONArray("plans").put(resumedEntry);
        storage.put(raw.toString());
        assertEquals("finished", store.claimDetailed("p-resumed-no-tomb", "app"));
    }
}
