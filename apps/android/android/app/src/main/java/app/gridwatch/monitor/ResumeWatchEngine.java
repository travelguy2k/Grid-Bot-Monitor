package app.gridwatch.monitor;

import java.io.IOException;
import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONObject;

/**
 * Pure-Java decision loop for Android's background resume watcher (no android.* imports).
 * ResumeWatchService is a thin foreground-service shell that invokes step() on one background
 * thread and sleeps for StepResult.nextDelayMs (waking early when the plugin updates plans).
 */
public final class ResumeWatchEngine {

    public static final long FAST_LOOP_MS = 5_000L;
    public static final long SLOW_LOOP_MS = 15_000L;
    public static final long BOT_STATUS_INTERVAL_MS = 60_000L;
    public static final long LIVE_STOCH_INTERVAL_MS = 15_000L;
    public static final long CLOSED_STOCH_MAX_INTERVAL_MS = 60_000L;
    public static final long CANDLE_CLOSE_SETTLE_MS = 3_000L;
    public static final long CANDLE_CLOSE_FALLBACK_MS = 15_000L;
    public static final long PERSIST_INTERVAL_MS = 30_000L;
    public static final long FIRST_FIRED_TIMEOUT_MS = ResumeRules.WATCH_GAP_MS;
    public static final long STALE_APP_CLAIM_MS = 120_000L;

    static final long[] BACKOFF_MS = {5_000L, 10_000L, 20_000L, 30_000L};

    /** Read-only market and bot status source. */
    public interface MarketData {
        Double lastPrice(String symbol) throws IOException;
        List<ResumeRules.Candle> klines(String symbol, String timeframe, int limit, long now) throws IOException;
        String botStatus(String botId) throws IOException;
    }

    /** Executes one bot resume (ResumeExecutor::execute in production). */
    public interface Executor {
        ResumeExecutor.Outcome execute(String botId);
    }

    /** Reports whether Pionex credentials are currently present in KeyVault. */
    public interface Credentials {
        boolean hasCredentials();
    }

    /** Sends user-visible alert notifications (alerts channel). */
    public interface WatchNotifier {
        void notifyAlert(String title, String body, String tag);
    }

    /** Outcome of one loop iteration. */
    public static final class StepResult {
        public final boolean hasActivePlans;
        public final long nextDelayMs;
        public final String ongoingTitle;
        public final String ongoingBody;
        public final boolean hadNetworkError;

        public StepResult(
                boolean hasActivePlans,
                long nextDelayMs,
                String ongoingTitle,
                String ongoingBody,
                boolean hadNetworkError) {
            this.hasActivePlans = hasActivePlans;
            this.nextDelayMs = nextDelayMs;
            this.ongoingTitle = ongoingTitle;
            this.ongoingBody = ongoingBody;
            this.hadNetworkError = hadNetworkError;
        }
    }

    public static final class OngoingSummary {
        public final String title;
        public final String body;

        public OngoingSummary(String title, String body) {
            this.title = title;
            this.body = body;
        }
    }

    private final ResumePlanStore store;
    private final MarketData marketData;
    private final Executor executor;
    private final Credentials credentials;
    private final ResumeClient.Clock clock;
    private final WatchNotifier notifier;

    private boolean startupRecoveryInitialized;
    private final Set<String> interruptedServiceClaims = new LinkedHashSet<>();

    private int consecutiveFailures;
    private boolean authErrorNotified;
    private boolean ipNotWhitelistedNotified;

    private final Map<String, Long> lastBotStatusAt = new HashMap<>();
    private final Map<String, Double> lastPrices = new HashMap<>();

    private final Map<String, List<ResumeRules.Candle>> cached1mCandles = new HashMap<>();
    private final Map<String, Long> last1mFetchedMinute = new HashMap<>();

    private final Map<String, List<ResumeRules.Candle>> cachedStochCandles = new HashMap<>();
    private final Map<String, Long> lastStochFetchAt = new HashMap<>();
    private final Map<String, Long> lastStochBucket = new HashMap<>();

    private final Map<String, ResumeRules.PriceTriggerWatcher> priceWatchers = new HashMap<>();
    private final Map<String, ResumeRules.StochConditionTracker> stochTrackers = new HashMap<>();
    private final Map<String, ResumeRules.Levels> trackerLevels = new HashMap<>();
    private final Map<String, Boolean> trackerHasBaseline = new HashMap<>();
    private final Map<String, Long> memLastWatchedAt = new HashMap<>();
    private final Map<String, Long> lastPersistedAt = new HashMap<>();
    private final Map<String, String> lastPersistedTrackerJson = new HashMap<>();
    private final Map<String, Map<String, Long>> lastObservedClosedOpen = new HashMap<>();
    private final Map<String, Map<String, Long>> lastObservedLiveOpen = new HashMap<>();

    public ResumeWatchEngine(
            ResumePlanStore store,
            MarketData marketData,
            Executor executor,
            Credentials credentials,
            ResumeClient.Clock clock,
            WatchNotifier notifier) {
        this.store = store;
        this.marketData = marketData;
        this.executor = executor;
        this.credentials = credentials == null ? () -> true : credentials;
        this.clock = clock == null ? System::currentTimeMillis : clock;
        this.notifier = notifier == null ? (t, b, tag) -> {} : notifier;
    }

    /** Snapshots service-owned "firing" plans left behind by a previous process death. */
    public void initStartupRecovery() {
        startupRecoveryInitialized = true;
        interruptedServiceClaims.clear();
        for (ResumePlanStore.StoredPlan p : store.listFiringByOwner("service")) {
            interruptedServiceClaims.add(p.planId);
        }
    }

    /** Executes one iteration of the background watch loop. Never throws checked network errors. */
    public StepResult step() {
        long now = clock.now();
        if (!startupRecoveryInitialized) {
            initStartupRecovery();
        }

        List<ResumePlanStore.StoredPlan> allPlans = store.listPlans();
        pruneRemovedPlans(allPlans);

        if (!hasActiveIn(allPlans)) {
            consecutiveFailures = 0;
            return new StepResult(false, SLOW_LOOP_MS, null, null, false);
        }

        if (!credentials.hasCredentials()) {
            failWatchingForAuth(allPlans, "Missing Pionex API key. Open GridPilot to sign in again.");
            return finishStep(false);
        }

        boolean hadNetworkError = false;
        boolean authAborted = false;

        // 1. Resolve interrupted service claims from startup and stale app claims (> 120 s).
        ClaimRecoveryResult rec = resolveStaleClaims();
        hadNetworkError |= rec.hadNetworkError;
        if (rec.authFailed) {
            return finishStep(hadNetworkError);
        }

        // Reload after stale-claim updates and collect currently watching plans.
        allPlans = store.listPlans();
        List<ResumePlanStore.StoredPlan> watching = new ArrayList<>();
        for (ResumePlanStore.StoredPlan p : allPlans) {
            if (ResumePlanStore.STATUS_WATCHING.equals(p.status) && p.plan != null) {
                watching.add(p);
            }
        }

        if (watching.isEmpty()) {
            return finishStep(hadNetworkError);
        }

        // 2. Check bot status every 60 s per unique botId.
        Set<String> botStatusOk = new HashSet<>();
        Set<String> endedBotIds = new HashSet<>();
        Set<String> checkedBots = new HashSet<>();
        for (ResumePlanStore.StoredPlan p : watching) {
            if (p.botId == null || p.botId.isEmpty() || !checkedBots.add(p.botId)) continue;
            Long lastAt = lastBotStatusAt.get(p.botId);
            if (lastAt != null && now - lastAt < BOT_STATUS_INTERVAL_MS) {
                botStatusOk.add(p.botId);
                continue;
            }
            try {
                String st = marketData.botStatus(p.botId);
                if (st == null || st.isEmpty() || "unknown".equals(st)) {
                    hadNetworkError = true;
                } else {
                    lastBotStatusAt.put(p.botId, now);
                    botStatusOk.add(p.botId);
                    authErrorNotified = false;
                    ipNotWhitelistedNotified = false;
                    if ("running".equals(st) || "canceled".equals(st)) {
                        boolean isRunning = "running".equals(st);
                        String reason = isRunning ? "Bot is already running" : "Bot was canceled";
                        endedBotIds.add(p.botId);
                        boolean finishedAny = false;
                        for (ResumePlanStore.StoredPlan wp : watching) {
                            if (p.botId.equals(wp.botId)) {
                                if (store.finish(wp.planId, ResumePlanStore.KIND_ENDED, reason, lastKnownPrice(wp.symbol))) {
                                    finishedAny = true;
                                }
                            }
                        }
                        if (finishedAny) {
                            String title = isRunning
                                ? planLabel(p) + " is running again"
                                : planLabel(p) + " was canceled";
                            notifier.notifyAlert(title, "Background watch ended.", "resume_plan:" + p.planId);
                        }
                    }
                }
            } catch (IOException e) {
                if (isIpNotWhitelisted(e)) {
                    // Phone may have switched networks; treat like a network error and keep retrying.
                    notifyIpNotWhitelistedOnce();
                    hadNetworkError = true;
                } else if (isAuthOrPermission(e)) {
                    failWatchingForAuth(watching, authMessage(e));
                    authAborted = true;
                    break;
                } else {
                    hadNetworkError = true;
                }
            }
        }
        if (authAborted) {
            return finishStep(hadNetworkError);
        }

        // Remove plans whose bot already became running or canceled.
        List<ResumePlanStore.StoredPlan> activeWatching = new ArrayList<>();
        for (ResumePlanStore.StoredPlan p : watching) {
            if (endedBotIds.contains(p.botId)) continue;
            // Enforce 90 s timeout since firstFiredAt after prior NOT_SENT releases.
            if (p.firstFiredAt > 0L && now - p.firstFiredAt >= FIRST_FIRED_TIMEOUT_MS) {
                if (isStillWatchingInStore(p.planId)) {
                    String msg = "Could not send resume in time. Resume now?";
                    store.finish(p.planId, ResumePlanStore.KIND_ASKING, msg, lastKnownPrice(p.symbol));
                    notifier.notifyAlert(
                        planLabel(p) + ": resume timed out",
                        "Could not reach Pionex in time. Resume now?",
                        "resume_plan:" + p.planId);
                }
                continue;
            }
            activeWatching.add(p);
        }

        if (activeWatching.isEmpty()) {
            return finishStep(hadNetworkError);
        }

        // 3. Classify gap vs normal plans and determine market data needed once per symbol/timeframe.
        Map<String, Long> effectiveWatched = new HashMap<>();
        Set<String> gapPlanIds = new HashSet<>();
        Set<String> tickerSymbols = new LinkedHashSet<>();
        Map<String, Integer> gap1mNeed = new LinkedHashMap<>();
        Set<String> normal1mSymbols = new LinkedHashSet<>();
        Map<String, StochFetchNeed> stochNeeds = new LinkedHashMap<>();

        for (ResumePlanStore.StoredPlan p : activeWatching) {
            long eff = effectiveLastWatchedAt(p);
            effectiveWatched.put(p.planId, eff);
            boolean isGap = eff > 0L && now - eff > ResumeRules.WATCH_GAP_MS;
            if (isGap) gapPlanIds.add(p.planId);

            boolean devPrice = hasDevicePrice(p.plan);
            if (devPrice && p.symbol != null && !p.symbol.isEmpty()) {
                if (isGap) {
                    int mins = (int) Math.min(500L, Math.max(5L, ((now - eff + 59_999L) / 60_000L) + 5L));
                    Integer cur = gap1mNeed.get(p.symbol);
                    gap1mNeed.put(p.symbol, cur == null ? mins : Math.max(cur, mins));
                } else {
                    tickerSymbols.add(p.symbol);
                    if ("candle_close_1m".equals(p.plan.price.antiWick.mode)) {
                        normal1mSymbols.add(p.symbol);
                    }
                }
            }

            if (p.plan.stoch != null && p.symbol != null && !p.symbol.isEmpty()) {
                ResumePlanStore.StochSettings ss = p.stochSettings != null
                    ? p.stochSettings : new ResumePlanStore.StochSettings();
                int baseWarmup = ss.rsiLength + ss.stochLength + ss.kSmoothing + ss.dSmoothing + 200;
                boolean wantLive = "live".equals(p.plan.stoch.evaluate);
                for (String tf : p.plan.stoch.timeframes) {
                    long tfMs = intervalMs(tf);
                    if (tfMs <= 0L) continue;
                    String key = tfKey(p.symbol, tf);
                    StochFetchNeed need = stochNeeds.get(key);
                    if (need == null) {
                        need = new StochFetchNeed(p.symbol, tf, tfMs);
                        stochNeeds.put(key, need);
                    }
                    int count = Math.max(250, baseWarmup);
                    if (isGap) {
                        long gapCandles = ((now - eff + tfMs - 1L) / tfMs) + 200L;
                        count = (int) Math.max(count, gapCandles);
                        need.forGap = true;
                    }
                    need.limit = Math.min(500, Math.max(need.limit, count));
                    need.wantLive |= wantLive;
                }
            }
        }

        // 4. Fetch ticker prices once per symbol.
        Set<String> priceReadOk = new HashSet<>();
        for (String sym : tickerSymbols) {
            try {
                Double px = marketData.lastPrice(sym);
                if (px != null && Double.isFinite(px) && px > 0.0) {
                    lastPrices.put(sym, px);
                    priceReadOk.add(sym);
                } else {
                    hadNetworkError = true;
                }
            } catch (IOException e) {
                hadNetworkError = true;
            }
        }

        // 5. Fetch 1m klines once per symbol (for gap checks and/or candle_close_1m).
        Set<String> all1mSymbols = new LinkedHashSet<>(gap1mNeed.keySet());
        all1mSymbols.addAll(normal1mSymbols);
        Map<String, List<ResumeRules.Candle>> gap1mFetched = new HashMap<>();
        Set<String> candles1mAvailable = new HashSet<>();
        long currentMinuteStart = (now / 60_000L) * 60_000L;

        for (String sym : all1mSymbols) {
            Integer gapLimit = gap1mNeed.get(sym);
            boolean needGapFetch = gapLimit != null;
            Long lastMin = last1mFetchedMinute.get(sym);
            boolean needNormalFetch = normal1mSymbols.contains(sym)
                && (!cached1mCandles.containsKey(sym)
                    || (now - currentMinuteStart >= CANDLE_CLOSE_SETTLE_MS
                        && (lastMin == null || lastMin < currentMinuteStart)));

            if (needGapFetch || needNormalFetch) {
                int limit = needGapFetch ? Math.max(5, gapLimit) : 5;
                try {
                    List<ResumeRules.Candle> candles = marketData.klines(sym, "1m", limit, now);
                    if (candles != null && !candles.isEmpty()) {
                        List<ResumeRules.Candle> stamped = stampClosedAtFetch(candles, 60_000L, now);
                        cached1mCandles.put(sym, stamped);
                        if (needGapFetch) gap1mFetched.put(sym, stamped);
                        candles1mAvailable.add(sym);
                        if (now - currentMinuteStart >= CANDLE_CLOSE_SETTLE_MS
                                && (hasClosedAtOrAfter(stamped, currentMinuteStart - 60_000L)
                                    || now - currentMinuteStart >= CANDLE_CLOSE_FALLBACK_MS)) {
                            last1mFetchedMinute.put(sym, currentMinuteStart);
                        }
                    } else {
                        hadNetworkError = true;
                    }
                } catch (IOException e) {
                    hadNetworkError = true;
                }
            } else if (cached1mCandles.containsKey(sym)) {
                candles1mAvailable.add(sym);
            }
        }

        // 6. Fetch Stoch klines once per (symbol, timeframe).
        Set<String> stochTfAvailable = new HashSet<>();
        Set<String> stochTfFetchedThisPass = new HashSet<>();
        for (Map.Entry<String, StochFetchNeed> e : stochNeeds.entrySet()) {
            String key = e.getKey();
            StochFetchNeed need = e.getValue();
            long currentBucket = (now / need.tfMs) * need.tfMs;
            Long lastFetch = lastStochFetchAt.get(key);
            Long lastBucket = lastStochBucket.get(key);
            boolean candleClosedDue = (now - currentBucket >= CANDLE_CLOSE_SETTLE_MS)
                && (lastBucket == null || lastBucket < currentBucket);
            boolean intervalDue = lastFetch == null
                || (need.wantLive && now - lastFetch >= LIVE_STOCH_INTERVAL_MS)
                || (!need.wantLive && now - lastFetch >= CLOSED_STOCH_MAX_INTERVAL_MS);
            boolean fetchDue = need.forGap || intervalDue || candleClosedDue;

            if (fetchDue) {
                try {
                    List<ResumeRules.Candle> candles = marketData.klines(need.symbol, need.tf, need.limit, now);
                    if (candles != null && !candles.isEmpty()) {
                        List<ResumeRules.Candle> stamped = stampClosedAtFetch(candles, need.tfMs, now);
                        cachedStochCandles.put(key, stamped);
                        lastStochFetchAt.put(key, now);
                        stochTfAvailable.add(key);
                        stochTfFetchedThisPass.add(key);
                        if (now - currentBucket >= CANDLE_CLOSE_SETTLE_MS
                                && (hasClosedAtOrAfter(stamped, currentBucket - need.tfMs)
                                    || now - currentBucket >= CANDLE_CLOSE_FALLBACK_MS)) {
                            lastStochBucket.put(key, currentBucket);
                        }
                    } else {
                        hadNetworkError = true;
                    }
                } catch (IOException ex) {
                    hadNetworkError = true;
                }
            } else if (cachedStochCandles.containsKey(key)) {
                stochTfAvailable.add(key);
            }
        }

        // 7. Evaluate each watching plan.
        Map<String, ResumePlanStore.RuntimeUpdate> runtimeUpdates = new LinkedHashMap<>();
        Map<String, String> pendingTrackerJson = new HashMap<>();

        for (ResumePlanStore.StoredPlan p : activeWatching) {
            long effLast = effectiveWatched.get(p.planId);
            boolean isGap = gapPlanIds.contains(p.planId);

            if (isGap) {
                hadNetworkError |= evaluateGapPlan(
                    p, effLast, now, gap1mFetched, stochTfFetchedThisPass, runtimeUpdates, pendingTrackerJson);
            } else {
                hadNetworkError |= evaluateNormalPlan(
                    p,
                    effLast,
                    now,
                    botStatusOk.contains(p.botId),
                    priceReadOk.contains(p.symbol),
                    candles1mAvailable.contains(p.symbol),
                    stochTfAvailable,
                    runtimeUpdates,
                    pendingTrackerJson);
            }
        }

        if (!runtimeUpdates.isEmpty() && store.updateRuntimes(runtimeUpdates)) {
            for (String pid : runtimeUpdates.keySet()) {
                lastPersistedAt.put(pid, now);
                String tJson = pendingTrackerJson.get(pid);
                if (tJson != null) lastPersistedTrackerJson.put(pid, tJson);
            }
        }

        return finishStep(hadNetworkError);
    }

    // ------------------------------------------------------------------ gap & normal evaluation

    private boolean evaluateGapPlan(
            ResumePlanStore.StoredPlan p,
            long gapFrom,
            long now,
            Map<String, List<ResumeRules.Candle>> gap1mFetched,
            Set<String> stochTfFetchedThisPass,
            Map<String, ResumePlanStore.RuntimeUpdate> runtimeUpdates,
            Map<String, String> pendingTrackerJson) {
        boolean devPrice = hasDevicePrice(p.plan);
        boolean hasStoch = p.plan.stoch != null && !p.plan.stoch.timeframes.isEmpty();

        if (devPrice && !gap1mFetched.containsKey(p.symbol)) {
            // Gap 1m candles could not be fetched: do not evaluate.
            return false;
        }
        if (hasStoch) {
            for (String tf : p.plan.stoch.timeframes) {
                if (!stochTfFetchedThisPass.contains(tfKey(p.symbol, tf))) {
                    // Missing any needed Stoch timeframe: feed none and do not evaluate.
                    return false;
                }
            }
        }

        boolean crossedWhileUnwatched = false;
        if (devPrice) {
            List<ResumeRules.Candle> raw1m = gap1mFetched.get(p.symbol);
            List<ResumeRules.Candle> gap1m = new ArrayList<>();
            for (ResumeRules.Candle c : raw1m) {
                if (c.openTime + 60_000L >= gapFrom && c.openTime <= now) {
                    gap1m.add(c);
                }
            }
            crossedWhileUnwatched = ResumeRules.crossedDuringGap(p.plan.price.up, p.plan.price.down, gap1m) != null;
        }

        boolean stochWhileUnwatched = false;
        ResumeRules.StochConditionTracker tracker = null;
        if (hasStoch) {
            boolean hadBaseline = p.trackerState != null || Boolean.TRUE.equals(trackerHasBaseline.get(p.planId));
            tracker = getOrCreateTracker(p);
            stochWhileUnwatched = replayStochDuringGap(p, tracker, gapFrom, now, !hadBaseline);
            trackerHasBaseline.put(p.planId, true);
        }

        boolean priceSatisfied = false;
        if (devPrice) {
            ResumeRules.PriceTriggerWatcher pw = priceWatchers.get(p.planId);
            priceSatisfied = pw != null && pw.isSatisfied();
        }
        boolean stochSatisfied = tracker != null && tracker.isSatisfied();

        ResumeRules.PlanInputs inputs = new ResumeRules.PlanInputs(
            now,
            p.pausedAt,
            priceSatisfied,
            stochSatisfied,
            gapFrom,
            crossedWhileUnwatched,
            stochWhileUnwatched
        );
        ResumeRules.PlanDecision decision = ResumeRules.evaluatePlan(p.plan, inputs);
        if ("wait".equals(decision.action)) {
            // Clean wait ends the gap immediately and persists the new lastWatchedAt + tracker state.
            memLastWatchedAt.put(p.planId, now);
            JSONObject tJson = tracker != null ? tracker.toJson() : null;
            runtimeUpdates.put(p.planId, new ResumePlanStore.RuntimeUpdate(tJson, now));
            if (tJson != null) pendingTrackerJson.put(p.planId, tJson.toString());
            return false;
        }

        return applyDecision(p, decision, tracker, now, runtimeUpdates, pendingTrackerJson);
    }

    private boolean evaluateNormalPlan(
            ResumePlanStore.StoredPlan p,
            long effLast,
            long now,
            boolean botStatusOk,
            boolean priceOk,
            boolean candles1mOk,
            Set<String> stochTfAvailable,
            Map<String, ResumePlanStore.RuntimeUpdate> runtimeUpdates,
            Map<String, String> pendingTrackerJson) {
        boolean devPrice = hasDevicePrice(p.plan);
        boolean need1m = devPrice && "candle_close_1m".equals(p.plan.price.antiWick.mode);
        boolean hasStoch = p.plan.stoch != null && !p.plan.stoch.timeframes.isEmpty();

        boolean marketInputsOk = true;
        ResumeRules.PriceTriggerWatcher pw = null;

        if (devPrice) {
            pw = getOrCreatePriceWatcher(p);
            if (priceOk) {
                pw.onPrice(lastPrices.get(p.symbol), now);
            } else {
                marketInputsOk = false;
            }
            if (need1m && !candles1mOk) {
                marketInputsOk = false;
            }
        }

        if (hasStoch) {
            for (String tf : p.plan.stoch.timeframes) {
                if (!stochTfAvailable.contains(tfKey(p.symbol, tf))) {
                    marketInputsOk = false;
                    break;
                }
            }
        }

        if (!marketInputsOk) {
            // Do not evaluate or advance lastWatchedAt when any needed market input is missing in this pass.
            return false;
        }

        if (need1m) {
            feedClosed1mCandles(p, pw, cached1mCandles.get(p.symbol));
        }

        ResumeRules.StochConditionTracker tracker = null;
        boolean sawNewCandle = false;
        boolean trackerChanged = false;
        JSONObject trackerJson = null;

        if (hasStoch) {
            tracker = getOrCreateTracker(p);
            sawNewCandle = feedStochAllTimeframes(p, tracker, now);
            trackerHasBaseline.put(p.planId, true);
            trackerJson = tracker.toJson();
            String prevJson = lastPersistedTrackerJson.get(p.planId);
            trackerChanged = !trackerJson.toString().equals(prevJson);
        }

        // A failed bot status read alone does not block evaluation (executor re-reads it),
        // but still prevents lastWatchedAt from advancing so prolonged outages trigger the gap rule.
        boolean allInputsOk = botStatusOk;

        boolean priceSatisfied = pw != null && pw.isSatisfied();
        boolean stochSatisfied = tracker != null && tracker.isSatisfied();

        ResumeRules.PlanInputs inputs = new ResumeRules.PlanInputs(
            now,
            p.pausedAt,
            priceSatisfied,
            stochSatisfied,
            effLast,
            false,
            false
        );
        ResumeRules.PlanDecision decision = ResumeRules.evaluatePlan(p.plan, inputs);
        if ("wait".equals(decision.action)) {
            if (allInputsOk) {
                memLastWatchedAt.put(p.planId, now);
                Long lastPersist = lastPersistedAt.get(p.planId);
                boolean persistDue = lastPersist == null || (now - lastPersist >= PERSIST_INTERVAL_MS);
                if (trackerChanged || sawNewCandle || persistDue) {
                    runtimeUpdates.put(p.planId, new ResumePlanStore.RuntimeUpdate(trackerJson, now));
                    if (trackerJson != null) pendingTrackerJson.put(p.planId, trackerJson.toString());
                }
            }
            return false;
        }

        return applyDecision(p, decision, tracker, now, runtimeUpdates, pendingTrackerJson);
    }

    // ------------------------------------------------------------------ decision actions

    private boolean applyDecision(
            ResumePlanStore.StoredPlan p,
            ResumeRules.PlanDecision decision,
            ResumeRules.StochConditionTracker tracker,
            long now,
            Map<String, ResumePlanStore.RuntimeUpdate> runtimeUpdates,
            Map<String, String> pendingTrackerJson) {
        double price = lastKnownPrice(p.symbol);
        if ("resume".equals(decision.action)) {
            return firePlan(p, decision.reason, tracker, price, runtimeUpdates, pendingTrackerJson);
        }
        if ("ask".equals(decision.action) || "notify_missed".equals(decision.action)) {
            if (!isStillWatchingInStore(p.planId)) return false;
            String reason = decision.reason != null && !decision.reason.isEmpty() ? decision.reason : "Resume condition reached";
            store.finish(p.planId, ResumePlanStore.KIND_ASKING, reason, price);
            notifier.notifyAlert(
                planLabel(p) + ": " + reason,
                "Resume now?",
                "resume_plan:" + p.planId);
            return false;
        }
        if ("max_wait".equals(decision.action)) {
            if ("resume".equals(decision.outcome)) {
                return firePlan(p, "maximum wait reached", tracker, price, runtimeUpdates, pendingTrackerJson);
            }
            if (!isStillWatchingInStore(p.planId)) return false;
            if ("notify".equals(decision.outcome)) {
                store.finish(p.planId, ResumePlanStore.KIND_ASKING, "Maximum wait reached", price);
                notifier.notifyAlert(
                    planLabel(p) + ": resume condition not met in time",
                    "Resume now?",
                    "resume_plan:" + p.planId);
            } else {
                store.markStopped(p.planId, "Maximum wait reached");
                notifier.notifyAlert(
                    planLabel(p) + ": resume condition not met in time",
                    "Staying paused.",
                    "resume_plan:" + p.planId);
            }
            return false;
        }
        return false;
    }

    /**
     * Claims the plan atomically and executes the resume. Returns true if a transient network/429
     * failure occurred (NOT_SENT) so the outer loop applies backoff.
     */
    private boolean firePlan(
            ResumePlanStore.StoredPlan p,
            String reason,
            ResumeRules.StochConditionTracker tracker,
            double price,
            Map<String, ResumePlanStore.RuntimeUpdate> runtimeUpdates,
            Map<String, String> pendingTrackerJson) {
        // Re-check the plan is still present and watching before claiming.
        ResumePlanStore.StoredPlan fresh = store.getPlan(p.planId);
        if (fresh == null || !ResumePlanStore.STATUS_WATCHING.equals(fresh.status)) {
            return false;
        }
        long nowBeforeClaim = clock.now();
        if (fresh.firstFiredAt > 0L && nowBeforeClaim - fresh.firstFiredAt >= FIRST_FIRED_TIMEOUT_MS) {
            store.finish(p.planId, ResumePlanStore.KIND_ASKING, "Could not send resume in time. Resume now?", price);
            notifier.notifyAlert(
                planLabel(p) + ": resume timed out",
                "Could not reach Pionex in time. Resume now?",
                "resume_plan:" + p.planId);
            return false;
        }

        String claimStatus = store.claimDetailed(p.planId, "service");
        if (!ResumePlanStore.CLAIM_GRANTED.equals(claimStatus)) {
            return false;
        }

        ResumePlanStore.StoredPlan claimed = store.getPlan(p.planId);
        long firstFiredAt = claimed != null && claimed.firstFiredAt > 0L ? claimed.firstFiredAt : nowBeforeClaim;

        ResumeExecutor.Outcome outcome = executor.execute(p.botId);
        if (outcome == null) {
            outcome = ResumeExecutor.Outcome.unconfirmed("No outcome returned. Check the bot in Pionex.", 1);
        }

        String label = planLabel(p);
        String why = reason != null && !reason.isEmpty() ? reason : "Resume condition met";
        String tag = "resume_plan:" + p.planId;

        switch (outcome.kind) {
            case RESUMED:
                authErrorNotified = false;
                ipNotWhitelistedNotified = false;
                store.finish(p.planId, ResumePlanStore.KIND_RESUMED, why, price);
                notifier.notifyAlert(label + " resumed", why, tag);
                return false;
            case ALREADY_RUNNING:
                authErrorNotified = false;
                ipNotWhitelistedNotified = false;
                store.finish(p.planId, ResumePlanStore.KIND_ENDED, "Bot is already running", price);
                notifier.notifyAlert(label + " already running", "Background watch ended.", tag);
                return false;
            case NOT_PAUSED: {
                authErrorNotified = false;
                ipNotWhitelistedNotified = false;
                String msg = outcome.reason != null && !outcome.reason.isEmpty()
                    ? outcome.reason : "Bot is no longer paused";
                store.finish(p.planId, ResumePlanStore.KIND_ENDED, msg, price);
                notifier.notifyAlert(label + " watch ended", msg, tag);
                return false;
            }
            case NOT_SENT: {
                if ("IP_NOT_WHITELISTED".equals(outcome.errorCode)) {
                    notifyIpNotWhitelistedOnce();
                }
                long afterNow = clock.now();
                if (afterNow - firstFiredAt >= FIRST_FIRED_TIMEOUT_MS) {
                    String msg = outcome.reason != null && !outcome.reason.isEmpty()
                        ? "Could not send resume in time: " + outcome.reason
                        : "Could not send resume in time";
                    store.finish(p.planId, ResumePlanStore.KIND_ASKING, msg, price);
                    notifier.notifyAlert(label + ": " + why, "Could not reach Pionex in time. Resume now?", tag);
                } else {
                    store.release(p.planId);
                    if (tracker != null) {
                        JSONObject tJson = tracker.toJson();
                        String s = tJson.toString();
                        if (!s.equals(lastPersistedTrackerJson.get(p.planId))) {
                            runtimeUpdates.put(p.planId, new ResumePlanStore.RuntimeUpdate(tJson, 0L));
                            pendingTrackerJson.put(p.planId, s);
                        }
                    }
                }
                return true;
            }
            case FAILED: {
                String msg = outcome.reason != null && !outcome.reason.isEmpty()
                    ? outcome.reason : "Resume failed";
                store.finish(p.planId, ResumePlanStore.KIND_FAILED, msg, price);
                if (outcome.isAuthOrPermissionError()) {
                    notifyAuthOnce(msg);
                } else {
                    notifier.notifyAlert(label + " resume failed", msg, tag);
                }
                return false;
            }
            case UNCONFIRMED:
            default: {
                String base = outcome.reason != null && !outcome.reason.isEmpty()
                    ? outcome.reason : "Could not confirm resume.";
                String msg = base.toLowerCase(Locale.US).contains("check the bot in pionex")
                    ? base : base + " Check the bot in Pionex.";
                store.finish(p.planId, ResumePlanStore.KIND_UNCONFIRMED, msg, price);
                notifier.notifyAlert(label + " resume unconfirmed", msg, tag);
                return false;
            }
        }
    }

    // ------------------------------------------------------------------ stale claims

    private static final class ClaimRecoveryResult {
        boolean hadNetworkError;
        boolean authFailed;
    }

    private ClaimRecoveryResult resolveStaleClaims() {
        ClaimRecoveryResult res = new ClaimRecoveryResult();

        // Interrupted "service" claims from startup (retried across loops if unreadable).
        if (!interruptedServiceClaims.isEmpty()) {
            Iterator<String> it = interruptedServiceClaims.iterator();
            while (it.hasNext()) {
                String planId = it.next();
                ResumePlanStore.StoredPlan p = store.getPlan(planId);
                if (p == null || !ResumePlanStore.STATUS_FIRING.equals(p.status) || !"service".equals(p.claimOwner)) {
                    it.remove();
                    continue;
                }
                int outcome = resolveOneStaleClaim(p, true);
                if (outcome == STALE_RESOLVED) {
                    it.remove();
                } else if (outcome == STALE_AUTH_ERROR) {
                    it.remove();
                    res.authFailed = true;
                    return res;
                } else {
                    res.hadNetworkError = true;
                }
            }
        }

        // Stale "app" claims older than 120 s.
        List<ResumePlanStore.StoredPlan> staleApp = store.listFiringOlderThan("app", STALE_APP_CLAIM_MS);
        for (ResumePlanStore.StoredPlan p : staleApp) {
            int outcome = resolveOneStaleClaim(p, false);
            if (outcome == STALE_AUTH_ERROR) {
                res.authFailed = true;
                return res;
            } else if (outcome == STALE_RETRY) {
                res.hadNetworkError = true;
            }
        }

        return res;
    }

    private static final int STALE_RESOLVED = 0;
    private static final int STALE_RETRY = 1;
    private static final int STALE_AUTH_ERROR = 2;

    private int resolveOneStaleClaim(ResumePlanStore.StoredPlan p, boolean serviceOwned) {
        try {
            String st = marketData.botStatus(p.botId);
            if ("running".equals(st)) {
                authErrorNotified = false;
                ipNotWhitelistedNotified = false;
                if (serviceOwned) {
                    store.finish(p.planId, ResumePlanStore.KIND_RESUMED, "Bot is running after interrupted resume", Double.NaN);
                    notifier.notifyAlert(planLabel(p) + " resumed", "Bot is running.", "resume_plan:" + p.planId);
                } else {
                    store.finish(p.planId, ResumePlanStore.KIND_ENDED, "Bot is already running", Double.NaN);
                }
                return STALE_RESOLVED;
            }
            if ("canceled".equals(st)) {
                authErrorNotified = false;
                ipNotWhitelistedNotified = false;
                store.finish(p.planId, ResumePlanStore.KIND_ENDED, "Bot was canceled", Double.NaN);
                return STALE_RESOLVED;
            }
            if ("paused".equals(st)) {
                authErrorNotified = false;
                ipNotWhitelistedNotified = false;
                String msg = "Previous resume did not complete. Resume now?";
                store.finish(p.planId, ResumePlanStore.KIND_ASKING, msg, Double.NaN);
                notifier.notifyAlert(
                    planLabel(p) + ": resume interrupted",
                    "Bot is still paused. Resume now?",
                    "resume_plan:" + p.planId);
                return STALE_RESOLVED;
            }
            // "resuming", "unknown", empty, etc. — unreadable / still transitioning: try later.
            return STALE_RETRY;
        } catch (IOException e) {
            if (isIpNotWhitelisted(e)) {
                notifyIpNotWhitelistedOnce();
                return STALE_RETRY;
            }
            if (isAuthOrPermission(e)) {
                String msg = authMessage(e);
                store.finish(p.planId, ResumePlanStore.KIND_FAILED, msg, Double.NaN);
                notifyAuthOnce(msg);
                failWatchingForAuth(store.listPlans(), msg);
                return STALE_AUTH_ERROR;
            }
            return STALE_RETRY;
        }
    }

    // ------------------------------------------------------------------ Stoch RSI & 1m helpers

    /**
     * Single rule for whether a candle was already closed and settled at fetch time.
     * Shared by PionexReadClient.klinesCandles and ResumeWatchEngine so cached forming candles
     * never flip to closed on a later clock tick before a fresh fetch.
     */
    public static boolean isCandleClosedAt(long openTime, long tfMs, long fetchTime) {
        return tfMs > 0L && openTime + tfMs + CANDLE_CLOSE_SETTLE_MS <= fetchTime;
    }

    private static List<ResumeRules.Candle> stampClosedAtFetch(
            List<ResumeRules.Candle> candles, long tfMs, long fetchTime) {
        List<ResumeRules.Candle> out = new ArrayList<>(candles.size());
        for (ResumeRules.Candle c : candles) {
            boolean closed = isCandleClosedAt(c.openTime, tfMs, fetchTime);
            if (c.closed == closed) {
                out.add(c);
            } else {
                out.add(new ResumeRules.Candle(c.openTime, c.high, c.low, c.close, closed));
            }
        }
        return out;
    }

    private void feedClosed1mCandles(
            ResumePlanStore.StoredPlan p,
            ResumeRules.PriceTriggerWatcher pw,
            List<ResumeRules.Candle> candles) {
        if (candles == null || candles.isEmpty()) return;
        long armedAt = p.plan.createdAt > 0L ? p.plan.createdAt : p.pausedAt;
        ResumeRules.Candle latestClosed = null;
        for (ResumeRules.Candle c : candles) {
            if (!c.closed) continue;
            long closeTime = c.openTime + 60_000L;
            if (closeTime >= armedAt) {
                if (latestClosed == null || c.openTime > latestClosed.openTime) {
                    latestClosed = c;
                }
            }
        }
        if (latestClosed != null) {
            pw.onCandleClose(latestClosed.close, true);
        }
    }

    private boolean feedStochAllTimeframes(
            ResumePlanStore.StoredPlan p,
            ResumeRules.StochConditionTracker tracker,
            long now) {
        ResumePlanStore.StochSettings ss = p.stochSettings != null
            ? p.stochSettings : new ResumePlanStore.StochSettings();
        boolean sawNewCandle = false;
        Map<String, Long> prevClosedMap = lastObservedClosedOpen.get(p.planId);
        if (prevClosedMap == null) {
            prevClosedMap = new HashMap<>();
            lastObservedClosedOpen.put(p.planId, prevClosedMap);
        }
        Map<String, Long> prevLiveMap = lastObservedLiveOpen.get(p.planId);
        if (prevLiveMap == null) {
            prevLiveMap = new HashMap<>();
            lastObservedLiveOpen.put(p.planId, prevLiveMap);
        }

        for (String tf : p.plan.stoch.timeframes) {
            long tfMs = intervalMs(tf);
            if (tfMs <= 0L) continue;
            List<ResumeRules.Candle> candles = cachedStochCandles.get(tfKey(p.symbol, tf));
            if (candles == null || candles.isEmpty()) continue;

            ResumeRules.StochObservation closedObs = latestClosedReading(candles, tf, ss);
            ResumeRules.StochObservation liveObs = latestLiveReading(candles, tf, tfMs, ss, now);

            if (closedObs != null) {
                Long prevOt = prevClosedMap.get(tf);
                if (prevOt == null || prevOt.longValue() != closedObs.openTime) {
                    sawNewCandle = true;
                    prevClosedMap.put(tf, closedObs.openTime);
                }
                tracker.observe(closedObs);
            }
            if (liveObs != null) {
                if ("live".equals(p.plan.stoch.evaluate)) {
                    Long prevLiveOt = prevLiveMap.get(tf);
                    if (prevLiveOt == null || prevLiveOt.longValue() != liveObs.openTime) {
                        sawNewCandle = true;
                        prevLiveMap.put(tf, liveObs.openTime);
                    }
                }
                tracker.observe(liveObs);
            }
        }
        return sawNewCandle;
    }

    private static final class GapEvent {
        final long closeTime;
        final int tfIndex;
        final ResumeRules.StochObservation obs;

        GapEvent(long closeTime, int tfIndex, ResumeRules.StochObservation obs) {
            this.closeTime = closeTime;
            this.tfIndex = tfIndex;
            this.obs = obs;
        }
    }

    /**
     * Replays closed Stoch RSI candles across (gapFrom, gapTo] in chronological close order.
     * Mirrors checkStochDuringGap in apps/web/src/engine/nativeResume.ts.
     */
    private boolean replayStochDuringGap(
            ResumePlanStore.StoredPlan p,
            ResumeRules.StochConditionTracker tracker,
            long gapFrom,
            long gapTo,
            boolean seedBaseline) {
        if (tracker.isSatisfied()) return true;
        ResumePlanStore.StochSettings ss = p.stochSettings != null
            ? p.stochSettings : new ResumePlanStore.StochSettings();
        List<ResumeRules.StochObservation> baselines = new ArrayList<>();
        List<GapEvent> events = new ArrayList<>();
        Map<String, Long> prevClosedMap = lastObservedClosedOpen.get(p.planId);
        if (prevClosedMap == null) {
            prevClosedMap = new HashMap<>();
            lastObservedClosedOpen.put(p.planId, prevClosedMap);
        }

        List<String> tfs = p.plan.stoch.timeframes;
        for (int idx = 0; idx < tfs.size(); idx++) {
            String tf = tfs.get(idx);
            long tfMs = intervalMs(tf);
            if (tfMs <= 0L) continue;
            List<ResumeRules.Candle> raw = cachedStochCandles.get(tfKey(p.symbol, tf));
            if (raw == null || raw.isEmpty()) continue;

            List<ResumeRules.Candle> closed = closedCandles(raw);
            if (closed.isEmpty()) continue;

            double[] closes = closesOf(closed);
            double[][] kd = StochRsiCalc.kdSeries(closes, ss.rsiLength, ss.stochLength, ss.kSmoothing, ss.dSmoothing);
            ResumeRules.StochObservation base = null;
            for (int i = 0; i < closed.size(); i++) {
                double k = kd[0][i];
                double d = kd[1][i];
                if (Double.isNaN(k) || Double.isNaN(d)) continue;
                long ot = closed.get(i).openTime;
                long closeTime = ot + tfMs;
                ResumeRules.StochObservation obs = new ResumeRules.StochObservation(tf, k, d, ot, true);
                if (closeTime <= gapFrom) {
                    base = obs;
                } else if (closeTime <= gapTo) {
                    events.add(new GapEvent(closeTime, idx, obs));
                }
            }
            if (base != null) baselines.add(base);
        }

        if (seedBaseline) {
            for (ResumeRules.StochObservation b : baselines) {
                tracker.observe(b);
                prevClosedMap.put(b.timeframe, b.openTime);
            }
        }

        Collections.sort(events, new Comparator<GapEvent>() {
            @Override
            public int compare(GapEvent a, GapEvent b) {
                int c = Long.compare(a.closeTime, b.closeTime);
                return c != 0 ? c : Integer.compare(a.tfIndex, b.tfIndex);
            }
        });

        for (GapEvent ev : events) {
            prevClosedMap.put(ev.obs.timeframe, ev.obs.openTime);
            if (tracker.observe(ev.obs)) return true;
        }

        if (!seedBaseline && "live".equals(p.plan.stoch.evaluate) && !events.isEmpty()) {
            ResumeRules.StochConditionTracker probe =
                new ResumeRules.StochConditionTracker(p.plan.stoch, p.levels);
            for (ResumeRules.StochObservation b : baselines) probe.observe(b);
            for (GapEvent ev : events) {
                if (probe.observe(ev.obs)) return true;
            }
        }

        return tracker.isSatisfied();
    }

    static ResumeRules.StochObservation latestClosedReading(
            List<ResumeRules.Candle> candles,
            String tf,
            ResumePlanStore.StochSettings ss) {
        if (candles == null || candles.isEmpty()) return null;
        List<ResumeRules.Candle> closed = closedCandles(candles);
        if (closed.isEmpty()) return null;
        double[][] kd = StochRsiCalc.kdSeries(
            closesOf(closed), ss.rsiLength, ss.stochLength, ss.kSmoothing, ss.dSmoothing);
        int last = closed.size() - 1;
        double k = kd[0][last];
        double d = kd[1][last];
        if (Double.isNaN(k) || Double.isNaN(d)) return null;
        return new ResumeRules.StochObservation(tf, k, d, closed.get(last).openTime, true);
    }

    static ResumeRules.StochObservation latestLiveReading(
            List<ResumeRules.Candle> candles,
            String tf,
            long tfMs,
            ResumePlanStore.StochSettings ss,
            long now) {
        if (candles == null || candles.isEmpty()) return null;
        ResumeRules.Candle newest = candles.get(candles.size() - 1);
        // Only emit a live reading while the newest candle is still forming and its window has not ended.
        if (newest.closed || newest.openTime + tfMs <= now) return null;
        double[][] kd = StochRsiCalc.kdSeries(
            closesOf(candles), ss.rsiLength, ss.stochLength, ss.kSmoothing, ss.dSmoothing);
        int last = candles.size() - 1;
        double k = kd[0][last];
        double d = kd[1][last];
        if (Double.isNaN(k) || Double.isNaN(d)) return null;
        return new ResumeRules.StochObservation(tf, k, d, newest.openTime, false);
    }

    private static List<ResumeRules.Candle> closedCandles(List<ResumeRules.Candle> candles) {
        List<ResumeRules.Candle> out = new ArrayList<>(candles.size());
        for (ResumeRules.Candle c : candles) {
            if (c.closed) out.add(c);
        }
        return out;
    }

    private static double[] closesOf(List<ResumeRules.Candle> candles) {
        double[] closes = new double[candles.size()];
        for (int i = 0; i < candles.size(); i++) {
            closes[i] = candles.get(i).close;
        }
        return closes;
    }

    private static boolean hasClosedAtOrAfter(
            List<ResumeRules.Candle> candles, long expectedOpenTime) {
        for (int i = candles.size() - 1; i >= 0; i--) {
            ResumeRules.Candle c = candles.get(i);
            if (c.closed) {
                return c.openTime >= expectedOpenTime;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ state & summary helpers

    private StepResult finishStep(boolean hadNetworkError) {
        List<ResumePlanStore.StoredPlan> afterPlans = store.listPlans();
        boolean hasActive = hasActiveIn(afterPlans);
        if (!hasActive) {
            consecutiveFailures = 0;
            return new StepResult(false, SLOW_LOOP_MS, null, null, hadNetworkError);
        }

        long baseDelay = needsFastLoop(afterPlans) ? FAST_LOOP_MS : SLOW_LOOP_MS;
        long delay;
        if (hadNetworkError) {
            consecutiveFailures = Math.min(consecutiveFailures + 1, BACKOFF_MS.length);
            delay = Math.max(baseDelay, BACKOFF_MS[consecutiveFailures - 1]);
        } else {
            consecutiveFailures = 0;
            delay = baseDelay;
        }

        OngoingSummary summary = formatOngoingSummary(afterPlans);
        return new StepResult(
            true,
            delay,
            summary != null ? summary.title : "GridPilot watching bots",
            summary != null ? summary.body : "",
            hadNetworkError
        );
    }

    private ResumeRules.PriceTriggerWatcher getOrCreatePriceWatcher(ResumePlanStore.StoredPlan p) {
        ResumeRules.PriceTriggerWatcher pw = priceWatchers.get(p.planId);
        if (pw == null) {
            pw = new ResumeRules.PriceTriggerWatcher(p.plan.price.up, p.plan.price.down, p.plan.price.antiWick);
            priceWatchers.put(p.planId, pw);
        }
        return pw;
    }

    private ResumeRules.StochConditionTracker getOrCreateTracker(ResumePlanStore.StoredPlan p) {
        ResumeRules.StochConditionTracker tracker = stochTrackers.get(p.planId);
        ResumeRules.Levels lv = p.levels != null ? p.levels : new ResumeRules.Levels(80.0, 20.0);
        ResumeRules.Levels prevLv = trackerLevels.get(p.planId);
        if (tracker == null) {
            tracker = ResumeRules.StochConditionTracker.fromJson(p.plan.stoch, lv, p.trackerState);
            stochTrackers.put(p.planId, tracker);
            trackerLevels.put(p.planId, lv);
            if (p.trackerState != null) {
                lastPersistedTrackerJson.put(p.planId, tracker.toJson().toString());
                trackerHasBaseline.put(p.planId, true);
            }
        } else if (prevLv == null || Double.compare(prevLv.overbought, lv.overbought) != 0
                || Double.compare(prevLv.oversold, lv.oversold) != 0) {
            // Settings updated OB/OS levels: rebuild tracker while keeping its runtime history.
            tracker = ResumeRules.StochConditionTracker.fromJson(p.plan.stoch, lv, tracker.toJson());
            stochTrackers.put(p.planId, tracker);
            trackerLevels.put(p.planId, lv);
        }
        return tracker;
    }

    private long effectiveLastWatchedAt(ResumePlanStore.StoredPlan p) {
        Long mem = memLastWatchedAt.get(p.planId);
        if (mem == null) return p.lastWatchedAt;
        return Math.max(p.lastWatchedAt, mem);
    }

    private double lastKnownPrice(String symbol) {
        if (symbol == null) return Double.NaN;
        Double px = lastPrices.get(symbol);
        return px != null ? px : Double.NaN;
    }

    private boolean isStillWatchingInStore(String planId) {
        ResumePlanStore.StoredPlan fresh = store.getPlan(planId);
        return fresh != null && ResumePlanStore.STATUS_WATCHING.equals(fresh.status);
    }

    private void failWatchingForAuth(List<ResumePlanStore.StoredPlan> plans, String message) {
        boolean failedAny = false;
        for (ResumePlanStore.StoredPlan p : plans) {
            if (ResumePlanStore.STATUS_WATCHING.equals(p.status)) {
                store.finish(p.planId, ResumePlanStore.KIND_FAILED, message, Double.NaN);
                failedAny = true;
            }
        }
        if (failedAny) {
            notifyAuthOnce(message);
        }
    }

    private void notifyAuthOnce(String message) {
        if (authErrorNotified) return;
        authErrorNotified = true;
        notifier.notifyAlert("GridPilot background resume failed", message, "resume_auth_error");
    }

    private void notifyIpNotWhitelistedOnce() {
        if (ipNotWhitelistedNotified) return;
        ipNotWhitelistedNotified = true;
        notifier.notifyAlert(
            "GridPilot cannot reach Pionex from this IP",
            "This device IP is not allowed by your Pionex API key. Still watching and retrying.",
            "resume_ip_not_whitelisted");
    }

    private void pruneRemovedPlans(List<ResumePlanStore.StoredPlan> current) {
        Set<String> keep = new HashSet<>();
        for (ResumePlanStore.StoredPlan p : current) {
            if (p != null && p.planId != null) keep.add(p.planId);
        }
        priceWatchers.keySet().retainAll(keep);
        stochTrackers.keySet().retainAll(keep);
        trackerLevels.keySet().retainAll(keep);
        trackerHasBaseline.keySet().retainAll(keep);
        memLastWatchedAt.keySet().retainAll(keep);
        lastPersistedAt.keySet().retainAll(keep);
        lastPersistedTrackerJson.keySet().retainAll(keep);
        lastObservedClosedOpen.keySet().retainAll(keep);
        lastObservedLiveOpen.keySet().retainAll(keep);
    }

    private static boolean hasActiveIn(List<ResumePlanStore.StoredPlan> plans) {
        for (ResumePlanStore.StoredPlan p : plans) {
            if (ResumePlanStore.STATUS_WATCHING.equals(p.status)
                    || ResumePlanStore.STATUS_FIRING.equals(p.status)) {
                return true;
            }
        }
        return false;
    }

    private static boolean needsFastLoop(List<ResumePlanStore.StoredPlan> plans) {
        for (ResumePlanStore.StoredPlan p : plans) {
            if (!ResumePlanStore.STATUS_WATCHING.equals(p.status) || p.plan == null) continue;
            if (hasDevicePrice(p.plan)) return true;
            if (p.plan.stoch != null && "live".equals(p.plan.stoch.evaluate)) return true;
        }
        return false;
    }

    static boolean hasDevicePrice(ResumeRules.ResumePlan plan) {
        return plan != null && plan.price != null && "device".equals(plan.price.executor);
    }

    static long intervalMs(String tf) {
        if (tf == null) return 0L;
        switch (tf) {
            case "1m": return 60_000L;
            case "5m": return 5 * 60_000L;
            case "15m": return 15 * 60_000L;
            case "1h": return 60 * 60_000L;
            default: return 0L;
        }
    }

    public static String pionexInterval(String tf) {
        if (tf == null) return "60M";
        switch (tf) {
            case "1m": return "1M";
            case "5m": return "5M";
            case "15m": return "15M";
            case "1h":
            default: return "60M";
        }
    }

    static boolean isIpNotWhitelisted(IOException e) {
        if (e instanceof ResumeClient.ApiException) {
            return ((ResumeClient.ApiException) e).isIpNotWhitelisted();
        }
        return false;
    }

    static boolean isAuthOrPermission(IOException e) {
        if (e instanceof ResumeClient.ApiException) {
            return ((ResumeClient.ApiException) e).isAuthOrPermissionError();
        }
        return false;
    }

    static boolean isRateLimited(IOException e) {
        if (e instanceof ResumeClient.ApiException) {
            ResumeClient.ApiException api = (ResumeClient.ApiException) e;
            return api.httpStatus == 429 || "RATE_LIMITED".equals(api.code);
        }
        if (e instanceof PionexReadClient.PionexException) {
            return ((PionexReadClient.PionexException) e).isRateLimited();
        }
        return false;
    }

    private static String authMessage(IOException e) {
        if (e instanceof ResumeClient.ApiException) {
            ResumeClient.ApiException api = (ResumeClient.ApiException) e;
            if (api.isPermissionDenied()) return "Pionex API key lacks Bot trading permission.";
            if (api.isIpNotWhitelisted()) return "This device IP is not allowed by your Pionex API key.";
            if (api.getMessage() != null && !api.getMessage().isEmpty()) return api.getMessage();
        }
        return "Pionex rejected your API key. Open GridPilot to check it.";
    }

    private static String tfKey(String symbol, String tf) {
        return symbol + "|" + tf;
    }

    private static String planLabel(ResumePlanStore.StoredPlan p) {
        if (p.shortName != null && !p.shortName.isEmpty()) return p.shortName;
        if (p.symbol != null && !p.symbol.isEmpty()) return p.symbol.split("_")[0];
        return "Bot";
    }

    /** Formats the ongoing foreground notification title and body describing active bots and triggers. */
    public static OngoingSummary formatOngoingSummary(List<ResumePlanStore.StoredPlan> plans) {
        List<ResumePlanStore.StoredPlan> active = new ArrayList<>();
        if (plans != null) {
            for (ResumePlanStore.StoredPlan p : plans) {
                if (ResumePlanStore.STATUS_WATCHING.equals(p.status)
                        || ResumePlanStore.STATUS_FIRING.equals(p.status)) {
                    active.add(p);
                }
            }
        }
        if (active.isEmpty()) return null;

        if (active.size() == 1) {
            ResumePlanStore.StoredPlan p = active.get(0);
            String name = planLabel(p);
            if (ResumePlanStore.STATUS_FIRING.equals(p.status)) {
                return new OngoingSummary("Resuming " + name, "Sending resume to Pionex…");
            }
            return new OngoingSummary("Watching " + name, "Waiting for " + describeWait(p.plan));
        }

        String title = "Watching " + active.size() + " bots";
        StringBuilder sb = new StringBuilder();
        int shown = Math.min(3, active.size());
        for (int i = 0; i < shown; i++) {
            ResumePlanStore.StoredPlan p = active.get(i);
            if (i > 0) sb.append(" · ");
            sb.append(planLabel(p)).append(": ");
            if (ResumePlanStore.STATUS_FIRING.equals(p.status)) {
                sb.append("resuming");
            } else {
                sb.append(describeWait(p.plan));
            }
        }
        if (active.size() > shown) {
            sb.append(" (+").append(active.size() - shown).append(" more)");
        }
        return new OngoingSummary(title, sb.toString());
    }

    private static String describeWait(ResumeRules.ResumePlan plan) {
        if (plan == null) return "resume condition";
        List<String> parts = new ArrayList<>();
        if (hasDevicePrice(plan)) {
            parts.add(describePrice(plan.price));
        }
        if (plan.stoch != null && !plan.stoch.timeframes.isEmpty()) {
            parts.add("Stoch RSI (" + join(plan.stoch.timeframes, "/") + ")");
        }
        if (plan.timer != null) {
            parts.add("timer");
        }
        if (parts.isEmpty()) {
            return "resume condition";
        }
        String sep = "stoch_and_price".equals(plan.combine) ? " and " : " or ";
        String text = join(parts, sep);
        if (plan.askFirst) text += " (ask first)";
        return text;
    }

    private static String describePrice(ResumeRules.PriceTrigger pt) {
        boolean hasUp = !Double.isNaN(pt.up);
        boolean hasDown = !Double.isNaN(pt.down);
        if (hasUp && hasDown) return "price " + fmtNum(pt.down) + "–" + fmtNum(pt.up);
        if (hasUp) return "price ≥ " + fmtNum(pt.up);
        if (hasDown) return "price ≤ " + fmtNum(pt.down);
        return "price";
    }

    private static String fmtNum(double v) {
        DecimalFormat df = new DecimalFormat("0.######", DecimalFormatSymbols.getInstance(Locale.US));
        return df.format(v);
    }

    private static String join(List<String> items, String sep) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) sb.append(sep);
            sb.append(items.get(i));
        }
        return sb.toString();
    }

    private static final class StochFetchNeed {
        final String symbol;
        final String tf;
        final long tfMs;
        int limit = 250;
        boolean wantLive;
        boolean forGap;

        StochFetchNeed(String symbol, String tf, long tfMs) {
            this.symbol = symbol;
            this.tf = tf;
            this.tfMs = tfMs;
        }
    }
}
