package app.gridwatch.monitor;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Pure-Java port of packages/core/src/triggers/{scheduler,price,stoch}.ts.
 * Must match the TypeScript reference on every vector in packages/core/test/vectors/resume-vectors.json.
 * Double.NaN stands for "no value" (null / undefined in TypeScript).
 */
public final class ResumeRules {

    /** A gap longer than this counts as "not watching" (device asleep, app killed). */
    public static final long WATCH_GAP_MS = 90_000L;

    private ResumeRules() {}

    // ------------------------------------------------------------------ JSON helpers

    static String optStringOrNull(JSONObject o, String key) {
        if (o == null || o.isNull(key)) return null;
        Object v = o.opt(key);
        return v == null || v == JSONObject.NULL ? null : String.valueOf(v);
    }

    static double optDoubleOrNaN(JSONObject o, String key) {
        if (o == null || o.isNull(key)) return Double.NaN;
        double d = o.optDouble(key, Double.NaN);
        return Double.isFinite(d) ? d : Double.NaN;
    }

    static void putFiniteOrNull(JSONObject o, String key, double v) throws JSONException {
        o.put(key, Double.isFinite(v) ? v : JSONObject.NULL);
    }

    // ------------------------------------------------------------------ plan types

    public static final class AntiWick {
        public final String mode;
        public final long ms;

        public AntiWick(String mode, long ms) {
            this.mode = mode == null ? "none" : mode;
            this.ms = ms;
        }

        public static AntiWick none() {
            return new AntiWick("none", 0L);
        }

        public static AntiWick hold(long ms) {
            return new AntiWick("hold", ms);
        }

        public static AntiWick candleClose1m() {
            return new AntiWick("candle_close_1m", 0L);
        }

        public static AntiWick fromJson(JSONObject j) {
            if (j == null) return none();
            String mode = optStringOrNull(j, "mode");
            if (mode == null) mode = "none";
            long ms = "hold".equals(mode) ? j.optLong("ms", 0L) : 0L;
            return new AntiWick(mode, ms);
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("mode", mode);
                if ("hold".equals(mode)) j.put("ms", ms);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize AntiWick", e);
            }
        }
    }

    public static final class PriceTrigger {
        public final double up;
        public final double down;
        public final String executor;
        public final AntiWick antiWick;

        public PriceTrigger(double up, double down, String executor, AntiWick antiWick) {
            this.up = up;
            this.down = down;
            this.executor = executor == null ? "device" : executor;
            this.antiWick = antiWick == null ? AntiWick.none() : antiWick;
        }

        public static PriceTrigger fromJson(JSONObject j) {
            if (j == null) return null;
            double up = optDoubleOrNaN(j, "up");
            double down = optDoubleOrNaN(j, "down");
            String executor = optStringOrNull(j, "executor");
            AntiWick aw = AntiWick.fromJson(j.optJSONObject("antiWick"));
            return new PriceTrigger(up, down, executor, aw);
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                putFiniteOrNull(j, "up", up);
                putFiniteOrNull(j, "down", down);
                j.put("executor", executor);
                j.put("antiWick", antiWick.toJson());
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize PriceTrigger", e);
            }
        }
    }

    /**
     * Stoch RSI condition.
     * On OB/OS transition kinds, NaN level/low/high means "optional, fall back to Levels".
     * On k_extreme, NaN low/high means "null, that bound is disabled".
     */
    public static final class StochCondition {
        public final String kind;
        public final String op;
        public final double level;
        public final double low;
        public final double high;

        public StochCondition(String kind, String op, double level, double low, double high) {
            this.kind = kind == null ? "" : kind;
            this.op = op;
            this.level = level;
            this.low = low;
            this.high = high;
        }

        public static StochCondition fromJson(JSONObject j) {
            if (j == null) return null;
            String kind = optStringOrNull(j, "kind");
            String op = optStringOrNull(j, "op");
            double level = optDoubleOrNaN(j, "level");
            double low = optDoubleOrNaN(j, "low");
            double high = optDoubleOrNaN(j, "high");
            return new StochCondition(kind, op, level, low, high);
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("kind", kind);
                if ("k_level".equals(kind)) {
                    if (op != null) j.put("op", op);
                    putFiniteOrNull(j, "level", level);
                } else if ("k_extreme".equals(kind)) {
                    putFiniteOrNull(j, "low", low);
                    putFiniteOrNull(j, "high", high);
                } else {
                    if (Double.isFinite(level)) j.put("level", level);
                    if (Double.isFinite(low)) j.put("low", low);
                    if (Double.isFinite(high)) j.put("high", high);
                }
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize StochCondition", e);
            }
        }
    }

    public static final class StochTriggerConfig {
        public final List<String> timeframes;
        public final int required;
        public final StochCondition condition;
        public final String evaluate;

        public StochTriggerConfig(List<String> timeframes, int required, StochCondition condition, String evaluate) {
            List<String> copy = new ArrayList<>();
            if (timeframes != null) copy.addAll(timeframes);
            this.timeframes = Collections.unmodifiableList(copy);
            this.required = required;
            this.condition = condition;
            this.evaluate = evaluate == null ? "candle_close" : evaluate;
        }

        public static StochTriggerConfig fromJson(JSONObject j) {
            if (j == null) return null;
            List<String> tfs = new ArrayList<>();
            JSONArray arr = j.optJSONArray("timeframes");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    if (!arr.isNull(i)) tfs.add(arr.optString(i));
                }
            }
            int req = j.optInt("required", 1);
            StochCondition cond = StochCondition.fromJson(j.optJSONObject("condition"));
            String eval = optStringOrNull(j, "evaluate");
            return new StochTriggerConfig(tfs, req, cond, eval);
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                JSONArray arr = new JSONArray();
                for (String tf : timeframes) arr.put(tf);
                j.put("timeframes", arr);
                j.put("required", required);
                if (condition != null) j.put("condition", condition.toJson());
                j.put("evaluate", evaluate);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize StochTriggerConfig", e);
            }
        }
    }

    public static final class TimerConfig {
        public final long at;
        public final String mode;

        public TimerConfig(long at, String mode) {
            this.at = at;
            this.mode = mode == null ? "whichever_first" : mode;
        }

        public static TimerConfig fromJson(JSONObject j) {
            if (j == null) return null;
            return new TimerConfig(j.optLong("at", 0L), optStringOrNull(j, "mode"));
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("at", at);
                j.put("mode", mode);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize TimerConfig", e);
            }
        }
    }

    public static final class MaxWaitConfig {
        public final long ms;
        public final String outcome;

        public MaxWaitConfig(long ms, String outcome) {
            this.ms = ms;
            this.outcome = outcome == null ? "notify" : outcome;
        }

        public static MaxWaitConfig fromJson(JSONObject j) {
            if (j == null) return null;
            return new MaxWaitConfig(j.optLong("ms", 0L), optStringOrNull(j, "outcome"));
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("ms", ms);
                j.put("outcome", outcome);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize MaxWaitConfig", e);
            }
        }
    }

    public static final class ResumePlan {
        public final String id;
        public final String botId;
        public final String symbol;
        public final long createdAt;
        public final double referencePrice;
        public final long referenceConfirmedAt;
        public final PriceTrigger price;
        public final StochTriggerConfig stoch;
        public final String combine;
        public final TimerConfig timer;
        public final long minPauseMs;
        public final MaxWaitConfig maxWait;
        public final boolean askFirst;
        public final String source;

        public ResumePlan(
                String id,
                String botId,
                String symbol,
                long createdAt,
                double referencePrice,
                long referenceConfirmedAt,
                PriceTrigger price,
                StochTriggerConfig stoch,
                String combine,
                TimerConfig timer,
                long minPauseMs,
                MaxWaitConfig maxWait,
                boolean askFirst,
                String source) {
            this.id = id;
            this.botId = botId;
            this.symbol = symbol;
            this.createdAt = createdAt;
            this.referencePrice = referencePrice;
            this.referenceConfirmedAt = referenceConfirmedAt;
            this.price = price;
            this.stoch = stoch;
            this.combine = combine == null ? "price_only" : combine;
            this.timer = timer;
            this.minPauseMs = minPauseMs;
            this.maxWait = maxWait;
            this.askFirst = askFirst;
            this.source = source;
        }

        public static ResumePlan fromJson(JSONObject j) {
            if (j == null) return null;
            JSONObject ref = j.optJSONObject("reference");
            double refPrice = ref == null ? Double.NaN : optDoubleOrNaN(ref, "price");
            long refAt = ref == null ? 0L : ref.optLong("confirmedAt", 0L);
            return new ResumePlan(
                optStringOrNull(j, "id"),
                optStringOrNull(j, "botId"),
                optStringOrNull(j, "symbol"),
                j.optLong("createdAt", 0L),
                refPrice,
                refAt,
                PriceTrigger.fromJson(j.optJSONObject("price")),
                StochTriggerConfig.fromJson(j.optJSONObject("stoch")),
                optStringOrNull(j, "combine"),
                TimerConfig.fromJson(j.optJSONObject("timer")),
                j.optLong("minPauseMs", 0L),
                MaxWaitConfig.fromJson(j.optJSONObject("maxWait")),
                j.optBoolean("askFirst", false),
                optStringOrNull(j, "source")
            );
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                if (id != null) j.put("id", id);
                if (botId != null) j.put("botId", botId);
                if (symbol != null) j.put("symbol", symbol);
                j.put("createdAt", createdAt);
                if (Double.isFinite(referencePrice)) {
                    JSONObject ref = new JSONObject();
                    ref.put("price", referencePrice);
                    ref.put("confirmedAt", referenceConfirmedAt);
                    j.put("reference", ref);
                } else {
                    j.put("reference", JSONObject.NULL);
                }
                if (price != null) j.put("price", price.toJson());
                if (stoch != null) j.put("stoch", stoch.toJson());
                j.put("combine", combine);
                if (timer != null) j.put("timer", timer.toJson());
                j.put("minPauseMs", minPauseMs);
                if (maxWait != null) j.put("maxWait", maxWait.toJson());
                j.put("askFirst", askFirst);
                if (source != null) j.put("source", source);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize ResumePlan", e);
            }
        }
    }

    // ------------------------------------------------------------------ scheduler

    public static final class PlanInputs {
        public final long now;
        public final long pausedAt;
        public final boolean priceSatisfied;
        public final boolean stochSatisfied;
        public final long lastWatchedAt;
        public final boolean crossedWhileUnwatched;
        public final boolean stochWhileUnwatched;

        public PlanInputs(
                long now,
                long pausedAt,
                boolean priceSatisfied,
                boolean stochSatisfied,
                long lastWatchedAt,
                boolean crossedWhileUnwatched,
                boolean stochWhileUnwatched) {
            this.now = now;
            this.pausedAt = pausedAt;
            this.priceSatisfied = priceSatisfied;
            this.stochSatisfied = stochSatisfied;
            this.lastWatchedAt = lastWatchedAt;
            this.crossedWhileUnwatched = crossedWhileUnwatched;
            this.stochWhileUnwatched = stochWhileUnwatched;
        }

        public PlanInputs(
                long now,
                long pausedAt,
                boolean priceSatisfied,
                boolean stochSatisfied,
                long lastWatchedAt,
                boolean crossedWhileUnwatched) {
            this(now, pausedAt, priceSatisfied, stochSatisfied, lastWatchedAt, crossedWhileUnwatched, false);
        }

        public static PlanInputs fromJson(JSONObject j) {
            return new PlanInputs(
                j.optLong("now", 0L),
                j.optLong("pausedAt", 0L),
                j.optBoolean("priceSatisfied", false),
                j.optBoolean("stochSatisfied", false),
                j.optLong("lastWatchedAt", 0L),
                j.optBoolean("crossedWhileUnwatched", false),
                j.optBoolean("stochWhileUnwatched", false)
            );
        }
    }

    public static final class PlanDecision {
        public final String action;
        public final String reason;
        public final String outcome;

        public PlanDecision(String action, String reason, String outcome) {
            this.action = action;
            this.reason = reason;
            this.outcome = outcome;
        }

        public static PlanDecision waitDecision() {
            return new PlanDecision("wait", null, null);
        }

        public static PlanDecision resume(String reason) {
            return new PlanDecision("resume", reason, null);
        }

        public static PlanDecision ask(String reason) {
            return new PlanDecision("ask", reason, null);
        }

        public static PlanDecision notifyMissed(String reason) {
            return new PlanDecision("notify_missed", reason, null);
        }

        public static PlanDecision maxWait(String outcome) {
            return new PlanDecision("max_wait", null, outcome);
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof PlanDecision)) return false;
            PlanDecision other = (PlanDecision) o;
            return Objects.equals(action, other.action)
                && Objects.equals(reason, other.reason)
                && Objects.equals(outcome, other.outcome);
        }

        @Override
        public int hashCode() {
            return Objects.hash(action, reason, outcome);
        }

        @Override
        public String toString() {
            return "PlanDecision{action=" + action + ", reason=" + reason + ", outcome=" + outcome + "}";
        }
    }

    /**
     * Decides what an armed resume plan should do now. Pure: the caller performs the action.
     * Never resumes late: if the trigger point passed while unwatched, it asks instead.
     */
    public static PlanDecision evaluatePlan(ResumePlan plan, PlanInputs i) {
        boolean gap = i.now - i.lastWatchedAt > WATCH_GAP_MS;
        long sincePause = i.now - i.pausedAt;

        boolean hasTimer = plan.timer != null;
        long timerAt = hasTimer ? plan.timer.at : 0L;
        boolean timerDue = hasTimer && i.now >= timerAt;
        boolean timerGate = hasTimer && "only_after".equals(plan.timer.mode) ? timerDue : true;

        boolean stochAllowed = sincePause >= plan.minPauseMs;
        boolean stochOk = plan.stoch != null && stochAllowed && i.stochSatisfied;
        boolean priceOk = plan.price != null && i.priceSatisfied;

        boolean conditionMet;
        String reason;
        switch (plan.combine == null ? "" : plan.combine) {
            case "price_only":
                conditionMet = priceOk;
                reason = "price level reached";
                break;
            case "stoch_only":
                conditionMet = stochOk;
                reason = "Stoch RSI condition met";
                break;
            case "stoch_or_price":
                conditionMet = stochOk || priceOk;
                reason = priceOk ? "price level reached" : "Stoch RSI condition met";
                break;
            case "stoch_and_price":
                conditionMet = stochOk && priceOk;
                reason = "price level reached and Stoch RSI condition met";
                break;
            default:
                conditionMet = false;
                reason = "";
                break;
        }
        boolean hasConditions = plan.price != null || plan.stoch != null;
        if (!hasConditions) conditionMet = false;

        boolean fire = conditionMet && timerGate;
        if (!fire && hasTimer && "whichever_first".equals(plan.timer.mode) && timerDue) {
            fire = true;
            reason = "timer ended";
        }
        if (!fire && !hasConditions && timerDue) {
            fire = true;
            reason = "timer ended";
        }

        if (fire) {
            boolean missedTimer = "timer ended".equals(reason) && gap && hasTimer && timerAt > i.lastWatchedAt;
            if (missedTimer || (gap && i.crossedWhileUnwatched)) {
                return PlanDecision.notifyMissed(reason);
            }
            if (gap && i.stochWhileUnwatched) {
                return PlanDecision.notifyMissed("Stoch RSI condition was met while this device was not watching");
            }
            return plan.askFirst ? PlanDecision.ask(reason) : PlanDecision.resume(reason);
        }

        if (gap && i.crossedWhileUnwatched) {
            return PlanDecision.notifyMissed("price level was crossed while this device was not watching");
        }
        if (gap && i.stochWhileUnwatched) {
            return PlanDecision.notifyMissed("Stoch RSI condition was met while this device was not watching");
        }

        if (plan.maxWait != null && sincePause >= plan.maxWait.ms) {
            if ("resume".equals(plan.maxWait.outcome)) {
                if (gap && i.pausedAt + plan.maxWait.ms > i.lastWatchedAt) {
                    return PlanDecision.notifyMissed("maximum wait passed while this device was not watching");
                }
                if (plan.askFirst) return PlanDecision.ask("maximum wait reached");
            }
            return PlanDecision.maxWait(plan.maxWait.outcome);
        }
        return PlanDecision.waitDecision();
    }

    // ------------------------------------------------------------------ price watcher & gap check

    public static final class Candle {
        public final long openTime;
        public final double high;
        public final double low;
        public final double close;
        public final boolean closed;

        public Candle(long openTime, double high, double low, double close, boolean closed) {
            this.openTime = openTime;
            this.high = high;
            this.low = low;
            this.close = close;
            this.closed = closed;
        }

        public Candle(double high, double low) {
            this(0L, high, low, Double.NaN, true);
        }
    }

    /**
     * Device-side price trigger with anti-wick confirmation.
     * Double.NaN for up or down means that side is disabled.
     */
    public static final class PriceTriggerWatcher {
        private final double up;
        private final double down;
        private final AntiWick antiWick;
        private Long pastSinceUp;
        private Long pastSinceDown;
        private boolean confirmedUp;
        private boolean confirmedDown;

        public PriceTriggerWatcher(double up, double down, AntiWick antiWick) {
            this.up = up;
            this.down = down;
            this.antiWick = antiWick == null ? AntiWick.none() : antiWick;
        }

        /** Live price tick. Returns "up", "down", or null. */
        public String onPrice(double price, long ts) {
            if (!Double.isNaN(up)) {
                boolean past = price >= up;
                if (!past) {
                    pastSinceUp = null;
                    confirmedUp = false;
                } else {
                    if (pastSinceUp == null) pastSinceUp = ts;
                    if ("none".equals(antiWick.mode)) {
                        confirmedUp = true;
                    } else if ("hold".equals(antiWick.mode) && ts - pastSinceUp >= antiWick.ms) {
                        confirmedUp = true;
                    }
                }
            }
            if (!Double.isNaN(down)) {
                boolean past = price <= down;
                if (!past) {
                    pastSinceDown = null;
                    confirmedDown = false;
                } else {
                    if (pastSinceDown == null) pastSinceDown = ts;
                    if ("none".equals(antiWick.mode)) {
                        confirmedDown = true;
                    } else if ("hold".equals(antiWick.mode) && ts - pastSinceDown >= antiWick.ms) {
                        confirmedDown = true;
                    }
                }
            }
            return satisfiedSide();
        }

        /** Closed 1-minute candle, used by candle_close_1m mode. */
        public String onCandleClose(double close, boolean closed) {
            if (!"candle_close_1m".equals(antiWick.mode) || !closed) return satisfiedSide();
            if (!Double.isNaN(up)) confirmedUp = close >= up;
            if (!Double.isNaN(down)) confirmedDown = close <= down;
            return satisfiedSide();
        }

        public String onCandleClose(Candle c) {
            if (c == null) return satisfiedSide();
            return onCandleClose(c.close, c.closed);
        }

        /** Remaining hold milliseconds, or null when not pending. */
        public Long holdRemainingMs(long now) {
            if (!"hold".equals(antiWick.mode)) return null;
            if (pastSinceUp != null && !confirmedUp) {
                return Math.max(0L, antiWick.ms - (now - pastSinceUp));
            }
            if (pastSinceDown != null && !confirmedDown) {
                return Math.max(0L, antiWick.ms - (now - pastSinceDown));
            }
            return null;
        }

        public String satisfiedSide() {
            if (confirmedUp) return "up";
            if (confirmedDown) return "down";
            return null;
        }

        public boolean isSatisfied() {
            return satisfiedSide() != null;
        }
    }

    /** Was a price level crossed during an unwatched gap? Returns "up", "down", or null. */
    public static String crossedDuringGap(double up, double down, List<Candle> gapCandles) {
        if (gapCandles == null) return null;
        for (Candle c : gapCandles) {
            if (!Double.isNaN(up) && c.high >= up) return "up";
            if (!Double.isNaN(down) && c.low <= down) return "down";
        }
        return null;
    }

    // ------------------------------------------------------------------ Stoch RSI condition tracker

    public static final class Levels {
        public final double overbought;
        public final double oversold;

        public Levels(double overbought, double oversold) {
            this.overbought = overbought;
            this.oversold = oversold;
        }

        public static Levels fromJson(JSONObject j) {
            if (j == null) return new Levels(80.0, 20.0);
            double ob = optDoubleOrNaN(j, "overbought");
            double os = optDoubleOrNaN(j, "oversold");
            return new Levels(Double.isNaN(ob) ? 80.0 : ob, Double.isNaN(os) ? 20.0 : os);
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("overbought", overbought);
                j.put("oversold", oversold);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize Levels", e);
            }
        }
    }

    public static final class StochObservation {
        public final String timeframe;
        public final double k;
        public final double d;
        public final long openTime;
        public final boolean closed;

        public StochObservation(String timeframe, double k, double d, long openTime, boolean closed) {
            this.timeframe = timeframe;
            this.k = k;
            this.d = d;
            this.openTime = openTime;
            this.closed = closed;
        }

        public static StochObservation fromJson(JSONObject j) {
            if (j == null) return null;
            return new StochObservation(
                optStringOrNull(j, "timeframe"),
                optDoubleOrNaN(j, "k"),
                optDoubleOrNaN(j, "d"),
                j.optLong("openTime", 0L),
                j.optBoolean("closed", false)
            );
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("timeframe", timeframe);
                putFiniteOrNull(j, "k", k);
                putFiniteOrNull(j, "d", d);
                j.put("openTime", openTime);
                j.put("closed", closed);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize StochObservation", e);
            }
        }
    }

    static boolean isLevelKind(StochCondition c) {
        return c != null && ("k_level".equals(c.kind) || "k_extreme".equals(c.kind));
    }

    static boolean levelTrue(StochCondition c, double k) {
        if (c == null) return false;
        if ("k_level".equals(c.kind)) {
            if (Double.isNaN(c.level)) return false;
            return ">=".equals(c.op) ? k >= c.level : k <= c.level;
        }
        if ("k_extreme".equals(c.kind)) {
            // On k_extreme, NaN (JSON null) disables that bound instead of falling back to OB/OS.
            return (!Double.isNaN(c.low) && k <= c.low) || (!Double.isNaN(c.high) && k >= c.high);
        }
        return false;
    }

    static boolean transition(StochCondition c, StochObservation prev, StochObservation cur, Levels lv) {
        if (c == null) return false;
        switch (c.kind) {
            case "k_cross_up_out_of_os": {
                double os = Double.isNaN(c.level) ? lv.oversold : c.level;
                return prev.k <= os && cur.k > os;
            }
            case "k_cross_down_out_of_ob": {
                double ob = Double.isNaN(c.level) ? lv.overbought : c.level;
                return prev.k >= ob && cur.k < ob;
            }
            case "k_cross_out_of_extreme": {
                double os = Double.isNaN(c.low) ? lv.oversold : c.low;
                double ob = Double.isNaN(c.high) ? lv.overbought : c.high;
                return (prev.k <= os && cur.k > os) || (prev.k >= ob && cur.k < ob);
            }
            case "kd_bull_cross_in_os": {
                double os = Double.isNaN(c.level) ? lv.oversold : c.level;
                return prev.k <= prev.d && cur.k > cur.d && Math.min(prev.k, cur.k) <= os;
            }
            case "kd_bear_cross_in_ob": {
                double ob = Double.isNaN(c.level) ? lv.overbought : c.level;
                return prev.k >= prev.d && cur.k < cur.d && Math.max(prev.k, cur.k) >= ob;
            }
            case "kd_cross_in_extreme": {
                double os = Double.isNaN(c.low) ? lv.oversold : c.low;
                double ob = Double.isNaN(c.high) ? lv.overbought : c.high;
                boolean bull = prev.k <= prev.d && cur.k > cur.d && Math.min(prev.k, cur.k) <= os;
                boolean bear = prev.k >= prev.d && cur.k < cur.d && Math.max(prev.k, cur.k) >= ob;
                return bull || bear;
            }
            case "k_level":
            case "k_extreme":
            default:
                return false;
        }
    }

    /**
     * Evaluates a Stoch RSI resume condition across 1-3 timeframes with serializable state.
     */
    public static final class StochConditionTracker {
        private final StochTriggerConfig cfg;
        private final Levels levels;
        private final Map<String, StochObservation> prev = new LinkedHashMap<>();
        private final Map<String, Boolean> met = new LinkedHashMap<>();
        private final Map<String, Boolean> levelBlocked = new LinkedHashMap<>();
        private String state = "armed";

        public StochConditionTracker(StochTriggerConfig cfg, Levels levels) {
            this.cfg = cfg;
            this.levels = levels == null ? new Levels(80.0, 20.0) : levels;
        }

        public String armState() {
            return state;
        }

        public boolean isSatisfied() {
            return "fired".equals(state);
        }

        /** Feed a reading. With evaluate=candle_close, readings from forming candles are ignored. */
        public boolean observe(StochObservation o) {
            if (o == null || cfg == null || !cfg.timeframes.contains(o.timeframe)) return false;
            if ("candle_close".equals(cfg.evaluate) && !o.closed) return false;
            if ("fired".equals(state)) return true;

            StochObservation prevObs = prev.get(o.timeframe);
            // In live mode many readings share one candle; compare with the reading from the previous candle.
            boolean comparable = prevObs != null
                && (!"live".equals(cfg.evaluate) || prevObs.openTime < o.openTime || prevObs.closed);
            boolean fired = false;

            boolean levelMode = isLevelKind(cfg.condition);
            if (levelMode) {
                boolean now = levelTrue(cfg.condition, o.k);
                if (prevObs == null) {
                    // First reading after arming: if already true, wait for a reset.
                    levelBlocked.put(o.timeframe, now);
                } else if (Boolean.TRUE.equals(levelBlocked.get(o.timeframe))) {
                    if (!now) levelBlocked.put(o.timeframe, false);
                } else {
                    fired = now;
                }
            } else if (prevObs != null && comparable) {
                fired = transition(cfg.condition, prevObs, o, levels);
            }

            if (prevObs == null || comparable || levelMode) {
                prev.put(o.timeframe, o);
            }
            met.put(o.timeframe, fired);

            boolean anyBlocked = false;
            for (Boolean b : levelBlocked.values()) {
                if (Boolean.TRUE.equals(b)) {
                    anyBlocked = true;
                    break;
                }
            }
            state = anyBlocked && levelMode ? "waiting_for_setup" : "armed";

            int metCount = 0;
            for (String tf : cfg.timeframes) {
                if (Boolean.TRUE.equals(met.get(tf))) metCount++;
            }
            if (metCount >= Math.min(cfg.required, cfg.timeframes.size())) {
                state = "fired";
                return true;
            }
            return false;
        }

        /** Serializes all runtime state so a process restart resumes without losing arming history. */
        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("state", state);

                JSONObject prevObj = new JSONObject();
                for (Map.Entry<String, StochObservation> e : prev.entrySet()) {
                    prevObj.put(e.getKey(), e.getValue().toJson());
                }
                j.put("prev", prevObj);

                JSONObject metObj = new JSONObject();
                for (Map.Entry<String, Boolean> e : met.entrySet()) {
                    metObj.put(e.getKey(), Boolean.TRUE.equals(e.getValue()));
                }
                j.put("met", metObj);

                JSONObject lbObj = new JSONObject();
                for (Map.Entry<String, Boolean> e : levelBlocked.entrySet()) {
                    lbObj.put(e.getKey(), Boolean.TRUE.equals(e.getValue()));
                }
                j.put("levelBlocked", lbObj);

                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize StochConditionTracker", e);
            }
        }

        public static StochConditionTracker fromJson(StochTriggerConfig cfg, Levels levels, JSONObject j) {
            StochConditionTracker t = new StochConditionTracker(cfg, levels);
            if (j == null) return t;
            String st = optStringOrNull(j, "state");
            if ("waiting_for_setup".equals(st) || "armed".equals(st) || "fired".equals(st)) {
                t.state = st;
            }
            JSONObject prevObj = j.optJSONObject("prev");
            if (prevObj != null) {
                Iterator<String> it = prevObj.keys();
                while (it.hasNext()) {
                    String tf = it.next();
                    JSONObject o = prevObj.optJSONObject(tf);
                    if (o == null) continue;
                    t.prev.put(tf, new StochObservation(
                        tf,
                        optDoubleOrNaN(o, "k"),
                        optDoubleOrNaN(o, "d"),
                        o.optLong("openTime", 0L),
                        o.optBoolean("closed", false)
                    ));
                }
            }
            JSONObject metObj = j.optJSONObject("met");
            if (metObj != null) {
                Iterator<String> it = metObj.keys();
                while (it.hasNext()) {
                    String tf = it.next();
                    t.met.put(tf, metObj.optBoolean(tf, false));
                }
            }
            JSONObject lbObj = j.optJSONObject("levelBlocked");
            if (lbObj != null) {
                Iterator<String> it = lbObj.keys();
                while (it.hasNext()) {
                    String tf = it.next();
                    t.levelBlocked.put(tf, lbObj.optBoolean(tf, false));
                }
            }
            return t;
        }
    }
}
