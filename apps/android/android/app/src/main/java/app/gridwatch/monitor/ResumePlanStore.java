package app.gridwatch.monitor;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Persisted state for native background resume watching.
 * All state lives in one JSON string behind Storage (SharedPreferences commit() on Android).
 * Every public method synchronizes on one static lock because the foreground service and the
 * Capacitor plugin share one process.
 */
public final class ResumePlanStore {

    public static final int MAX_OUTCOMES = 100;
    public static final int MAX_TOMBSTONES = 200;

    public static final String STATUS_WATCHING = "watching";
    public static final String STATUS_ASKING = "asking";
    public static final String STATUS_FIRING = "firing";
    public static final String STATUS_RESUMED = "resumed";
    public static final String STATUS_FAILED = "failed";
    public static final String STATUS_STOPPED = "stopped";

    public static final String KIND_RESUMED = "resumed";
    public static final String KIND_FAILED = "failed";
    public static final String KIND_ASKING = "asking";
    public static final String KIND_ENDED = "ended";
    public static final String KIND_UNCONFIRMED = "unconfirmed";

    public static final String CLAIM_GRANTED = "granted";
    public static final String CLAIM_FIRING = "firing";
    public static final String CLAIM_FINISHED = "finished";
    public static final String CLAIM_UNKNOWN = "unknown";
    public static final String CLAIM_ERROR = "error";

    /** Backing persistence. Android implementation uses SharedPreferences commit(), never apply(). */
    public interface Storage {
        String get();
        boolean put(String value);
    }

    private static final Object LOCK = new Object();

    private final Storage storage;
    private final ResumeClient.Clock clock;

    public ResumePlanStore(Storage storage) {
        this(storage, System::currentTimeMillis);
    }

    public ResumePlanStore(Storage storage, ResumeClient.Clock clock) {
        this.storage = storage;
        this.clock = clock == null ? System::currentTimeMillis : clock;
    }

    // ------------------------------------------------------------------ data models

    public static final class StochSettings {
        public int rsiLength = 14;
        public int stochLength = 14;
        public int kSmoothing = 3;
        public int dSmoothing = 3;

        public StochSettings() {}

        public StochSettings(int rsiLength, int stochLength, int kSmoothing, int dSmoothing) {
            this.rsiLength = rsiLength;
            this.stochLength = stochLength;
            this.kSmoothing = kSmoothing;
            this.dSmoothing = dSmoothing;
        }

        public static StochSettings fromJson(JSONObject j) {
            StochSettings s = new StochSettings();
            if (j == null) return s;
            s.rsiLength = Math.max(2, j.optInt("rsiLength", 14));
            s.stochLength = Math.max(2, j.optInt("stochLength", 14));
            s.kSmoothing = Math.max(1, j.optInt("kSmoothing", 3));
            s.dSmoothing = Math.max(1, j.optInt("dSmoothing", 3));
            return s;
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("rsiLength", rsiLength);
                j.put("stochLength", stochLength);
                j.put("kSmoothing", kSmoothing);
                j.put("dSmoothing", dSmoothing);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize StochSettings", e);
            }
        }
    }

    public static final class StoredPlan {
        public String planId;
        public String botId;
        public String symbol;
        public String shortName;
        public ResumeRules.ResumePlan plan;
        public long pausedAt;
        public StochSettings stochSettings = new StochSettings();
        public ResumeRules.Levels levels = new ResumeRules.Levels(80.0, 20.0);
        public boolean coinMargined;
        public JSONObject trackerState;
        public long lastWatchedAt;
        public String status = STATUS_WATCHING;
        public String claimOwner;
        public long claimedAt;
        public long firstFiredAt;
        public String note;

        public static StoredPlan fromJson(JSONObject j) {
            if (j == null) return null;
            JSONObject planObj = j.optJSONObject("plan");
            ResumeRules.ResumePlan rp = ResumeRules.ResumePlan.fromJson(planObj);
            String planId = ResumeRules.optStringOrNull(j, "planId");
            if ((planId == null || planId.isEmpty()) && rp != null) planId = rp.id;
            if (planId == null || planId.isEmpty()) return null;

            StoredPlan p = new StoredPlan();
            p.planId = planId;
            p.botId = ResumeRules.optStringOrNull(j, "botId");
            if ((p.botId == null || p.botId.isEmpty()) && rp != null) p.botId = rp.botId;
            p.symbol = ResumeRules.optStringOrNull(j, "symbol");
            if ((p.symbol == null || p.symbol.isEmpty()) && rp != null) p.symbol = rp.symbol;
            p.shortName = ResumeRules.optStringOrNull(j, "shortName");
            if (p.shortName == null || p.shortName.isEmpty()) {
                p.shortName = p.symbol != null ? p.symbol.split("_")[0] : "";
            }
            p.plan = rp;
            p.pausedAt = j.optLong("pausedAt", 0L);
            p.stochSettings = StochSettings.fromJson(j.optJSONObject("stochSettings"));
            p.levels = ResumeRules.Levels.fromJson(j.optJSONObject("levels"));
            p.coinMargined = j.optBoolean("coinMargined", false);
            p.trackerState = j.optJSONObject("trackerState");
            p.lastWatchedAt = j.optLong("lastWatchedAt", 0L);
            String st = ResumeRules.optStringOrNull(j, "status");
            p.status = isValidStatus(st) ? st : STATUS_WATCHING;
            p.claimOwner = ResumeRules.optStringOrNull(j, "claimOwner");
            p.claimedAt = j.optLong("claimedAt", 0L);
            p.firstFiredAt = j.optLong("firstFiredAt", 0L);
            p.note = ResumeRules.optStringOrNull(j, "note");
            return p;
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("planId", planId);
                j.put("botId", botId == null ? "" : botId);
                j.put("symbol", symbol == null ? "" : symbol);
                j.put("shortName", shortName == null ? "" : shortName);
                if (plan != null) j.put("plan", plan.toJson());
                j.put("pausedAt", pausedAt);
                j.put("stochSettings", (stochSettings == null ? new StochSettings() : stochSettings).toJson());
                j.put("levels", (levels == null ? new ResumeRules.Levels(80.0, 20.0) : levels).toJson());
                j.put("coinMargined", coinMargined);
                if (trackerState != null) j.put("trackerState", trackerState);
                j.put("lastWatchedAt", lastWatchedAt);
                j.put("status", status == null ? STATUS_WATCHING : status);
                j.put("claimOwner", claimOwner == null ? JSONObject.NULL : claimOwner);
                j.put("claimedAt", claimedAt);
                j.put("firstFiredAt", firstFiredAt);
                j.put("note", note == null ? JSONObject.NULL : note);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize StoredPlan", e);
            }
        }
    }

    public static final class OutcomeRecord {
        public String id;
        public String planId;
        public String botId;
        public String symbol;
        public long ts;
        public String kind;
        public String reason;
        public double price;

        public OutcomeRecord(
                String id,
                String planId,
                String botId,
                String symbol,
                long ts,
                String kind,
                String reason,
                double price) {
            this.id = id;
            this.planId = planId;
            this.botId = botId;
            this.symbol = symbol;
            this.ts = ts;
            this.kind = kind;
            this.reason = reason;
            this.price = price;
        }

        public static OutcomeRecord fromJson(JSONObject j) {
            if (j == null) return null;
            return new OutcomeRecord(
                ResumeRules.optStringOrNull(j, "id"),
                ResumeRules.optStringOrNull(j, "planId"),
                ResumeRules.optStringOrNull(j, "botId"),
                ResumeRules.optStringOrNull(j, "symbol"),
                j.optLong("ts", 0L),
                ResumeRules.optStringOrNull(j, "kind"),
                ResumeRules.optStringOrNull(j, "reason"),
                ResumeRules.optDoubleOrNaN(j, "price")
            );
        }

        public JSONObject toJson() {
            try {
                JSONObject j = new JSONObject();
                j.put("id", id);
                j.put("planId", planId);
                j.put("botId", botId == null ? "" : botId);
                j.put("symbol", symbol == null ? "" : symbol);
                j.put("ts", ts);
                j.put("kind", kind);
                j.put("reason", reason == null ? JSONObject.NULL : reason);
                ResumeRules.putFiniteOrNull(j, "price", price);
                return j;
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize OutcomeRecord", e);
            }
        }
    }

    /** Batch runtime update passed by the watcher loop when persisting tracker state and lastWatchedAt. */
    public static final class RuntimeUpdate {
        public final JSONObject trackerState;
        public final long lastWatchedAt;

        public RuntimeUpdate(JSONObject trackerState, long lastWatchedAt) {
            this.trackerState = trackerState;
            this.lastWatchedAt = lastWatchedAt;
        }
    }

    private static final class State {
        final Map<String, StoredPlan> plans = new LinkedHashMap<>();
        final List<OutcomeRecord> outcomes = new ArrayList<>();
        final LinkedHashSet<String> tombstones = new LinkedHashSet<>();
    }

    // ------------------------------------------------------------------ mutations

    /**
     * Full replacement of watched plans sent by the app (JSON array or {"plans":[...]}).
     * Already-known plan ids keep their runtime state; tombstoned ids are ignored;
     * missing ids are dropped unless currently firing.
     */
    public boolean replacePlans(String json) {
        if (json == null) throw new IllegalArgumentException("Plans JSON cannot be null");
        JSONArray arr;
        try {
            String trimmed = json.trim();
            if (trimmed.startsWith("[")) {
                arr = new JSONArray(trimmed);
            } else {
                JSONObject wrapper = new JSONObject(trimmed);
                arr = wrapper.optJSONArray("plans");
                if (arr == null) throw new IllegalArgumentException("Expected JSON array or {\"plans\":[...]}");
            }
        } catch (JSONException e) {
            throw new IllegalArgumentException("Invalid plans JSON", e);
        }

        synchronized (LOCK) {
            State s = loadLocked();
            Map<String, StoredPlan> next = new LinkedHashMap<>();
            long now = clock.now();

            for (int i = 0; i < arr.length(); i++) {
                StoredPlan incoming = StoredPlan.fromJson(arr.optJSONObject(i));
                if (incoming == null) continue;
                if (s.tombstones.contains(incoming.planId)) continue;

                StoredPlan existing = s.plans.get(incoming.planId);
                if (existing != null) {
                    // Keep runtime state, refresh config fields (e.g. Stoch settings from Settings).
                    incoming.trackerState = existing.trackerState;
                    incoming.lastWatchedAt = existing.lastWatchedAt;
                    incoming.status = existing.status;
                    incoming.claimOwner = existing.claimOwner;
                    incoming.claimedAt = existing.claimedAt;
                    incoming.firstFiredAt = existing.firstFiredAt;
                    incoming.note = existing.note;
                } else {
                    if (incoming.lastWatchedAt <= 0L) incoming.lastWatchedAt = now;
                    // App sync cannot place a brand-new plan directly into firing.
                    if (STATUS_FIRING.equals(incoming.status)) incoming.status = STATUS_WATCHING;
                    incoming.claimOwner = null;
                    incoming.claimedAt = 0L;
                    incoming.firstFiredAt = 0L;
                }
                next.put(incoming.planId, incoming);
            }

            // Missing plans are dropped unless currently firing.
            for (StoredPlan existing : s.plans.values()) {
                if (!next.containsKey(existing.planId) && STATUS_FIRING.equals(existing.status)) {
                    next.put(existing.planId, existing);
                }
            }

            s.plans.clear();
            s.plans.putAll(next);
            return saveLocked(s);
        }
    }

    /**
     * Atomically claims a plan for resume execution. Returns true strictly once:
     * moves watching/asking/failed/stopped to firing and persists BEFORE returning true.
     * Returns false if already firing, resumed, missing, tombstoned, or storage.put() failed.
     */
    public boolean claim(String planId, String owner) {
        return CLAIM_GRANTED.equals(claimDetailed(planId, owner));
    }

    /**
     * Atomically claims a plan for resume execution and returns one of:
     * "granted", "firing", "finished" (tombstoned or resumed), "unknown" (no such plan), or
     * "error" (invalid owner or storage.put() failed).
     */
    public String claimDetailed(String planId, String owner) {
        if (planId == null || planId.isEmpty()) return CLAIM_UNKNOWN;
        if (owner == null || owner.isEmpty()) return CLAIM_ERROR;
        synchronized (LOCK) {
            State s = loadLocked();
            if (s.tombstones.contains(planId)) return CLAIM_FINISHED;
            StoredPlan p = s.plans.get(planId);
            if (p == null) return CLAIM_UNKNOWN;
            if (STATUS_FIRING.equals(p.status)) return CLAIM_FIRING;
            if (STATUS_RESUMED.equals(p.status)) return CLAIM_FINISHED;
            if (!isClaimableStatus(p.status)) return CLAIM_ERROR;
            long now = clock.now();
            p.status = STATUS_FIRING;
            p.claimOwner = owner;
            p.claimedAt = now;
            if (p.firstFiredAt <= 0L) p.firstFiredAt = now;
            return saveLocked(s) ? CLAIM_GRANTED : CLAIM_ERROR;
        }
    }

    /**
     * Releases a "firing" claim back to "watching" when no resume POST was sent (NOT_SENT).
     * Preserves firstFiredAt across releases so callers can track when the plan first triggered.
     */
    public boolean release(String planId) {
        if (planId == null || planId.isEmpty()) return false;
        synchronized (LOCK) {
            State s = loadLocked();
            StoredPlan p = s.plans.get(planId);
            if (p == null || !STATUS_FIRING.equals(p.status)) return false;
            p.status = STATUS_WATCHING;
            p.claimOwner = null;
            p.claimedAt = 0L;
            return saveLocked(s);
        }
    }

    /**
     * Records an outcome for a plan and updates its status.
     * Kinds "resumed" and "ended" add the planId to tombstones so it can never be re-armed.
     */
    public boolean finish(String planId, String kind, String reason, double price) {
        if (planId == null || planId.isEmpty() || kind == null || kind.isEmpty()) return false;
        synchronized (LOCK) {
            State s = loadLocked();
            StoredPlan p = s.plans.get(planId);
            if (p == null) return false;

            p.claimOwner = null;
            p.claimedAt = 0L;
            p.note = reason;
            switch (kind) {
                case KIND_RESUMED:
                    p.status = STATUS_RESUMED;
                    addTombstone(s, planId);
                    break;
                case KIND_ENDED:
                    p.status = STATUS_STOPPED;
                    addTombstone(s, planId);
                    break;
                case KIND_ASKING:
                    p.status = STATUS_ASKING;
                    break;
                case KIND_FAILED:
                case KIND_UNCONFIRMED:
                    p.status = STATUS_FAILED;
                    break;
                default:
                    p.status = STATUS_STOPPED;
                    break;
            }

            OutcomeRecord rec = new OutcomeRecord(
                UUID.randomUUID().toString(),
                p.planId,
                p.botId,
                p.symbol,
                clock.now(),
                kind,
                reason,
                price
            );
            s.outcomes.add(rec);
            trimOutcomes(s);
            return saveLocked(s);
        }
    }

    /** Finishes an app-owned claim without adding a duplicate background outcome record. */
    public boolean finishClaim(String planId, boolean ok, String note) {
        if (planId == null || planId.isEmpty()) return false;
        synchronized (LOCK) {
            State s = loadLocked();
            StoredPlan p = s.plans.get(planId);
            if (p == null) return false;
            p.claimOwner = null;
            p.claimedAt = 0L;
            p.note = note;
            if (ok) {
                p.status = STATUS_RESUMED;
                addTombstone(s, planId);
            } else {
                p.status = STATUS_FAILED;
            }
            return saveLocked(s);
        }
    }

    /** Moves a plan to stopped without recording an outcome (e.g. max_wait stay_paused). */
    public boolean markStopped(String planId, String note) {
        if (planId == null || planId.isEmpty()) return false;
        synchronized (LOCK) {
            State s = loadLocked();
            StoredPlan p = s.plans.get(planId);
            if (p == null) return false;
            p.claimOwner = null;
            p.claimedAt = 0L;
            p.status = STATUS_STOPPED;
            p.note = note;
            return saveLocked(s);
        }
    }

    /** Removes acknowledged outcomes by id and persists. */
    public boolean ackOutcomes(Collection<String> ids) {
        if (ids == null || ids.isEmpty()) return true;
        Set<String> drop = new HashSet<>(ids);
        synchronized (LOCK) {
            State s = loadLocked();
            boolean changed = false;
            Iterator<OutcomeRecord> it = s.outcomes.iterator();
            while (it.hasNext()) {
                if (drop.contains(it.next().id)) {
                    it.remove();
                    changed = true;
                }
            }
            return !changed || saveLocked(s);
        }
    }

    /** Persists updated tracker state and/or lastWatchedAt for a single plan. */
    public boolean updateRuntime(String planId, JSONObject trackerState, long lastWatchedAt) {
        if (planId == null || planId.isEmpty()) return false;
        Map<String, RuntimeUpdate> map = Collections.singletonMap(planId, new RuntimeUpdate(trackerState, lastWatchedAt));
        return updateRuntimes(map);
    }

    /** Persists updated tracker state and/or lastWatchedAt for multiple plans in one commit. */
    public boolean updateRuntimes(Map<String, RuntimeUpdate> updates) {
        if (updates == null || updates.isEmpty()) return true;
        synchronized (LOCK) {
            State s = loadLocked();
            boolean changed = false;
            for (Map.Entry<String, RuntimeUpdate> e : updates.entrySet()) {
                StoredPlan p = s.plans.get(e.getKey());
                RuntimeUpdate u = e.getValue();
                if (p == null || u == null) continue;
                if (u.trackerState != null) {
                    p.trackerState = u.trackerState;
                    changed = true;
                }
                if (u.lastWatchedAt > 0L) {
                    p.lastWatchedAt = u.lastWatchedAt;
                    changed = true;
                }
            }
            return !changed || saveLocked(s);
        }
    }

    /** Wipes all plans, outcomes, and tombstones (called on sign-out / clearCredentials). */
    public boolean clear() {
        synchronized (LOCK) {
            return saveLocked(new State());
        }
    }

    // ------------------------------------------------------------------ queries

    public List<StoredPlan> listPlans() {
        synchronized (LOCK) {
            return new ArrayList<>(loadLocked().plans.values());
        }
    }

    public StoredPlan getPlan(String planId) {
        if (planId == null) return null;
        synchronized (LOCK) {
            return loadLocked().plans.get(planId);
        }
    }

    public List<OutcomeRecord> listOutcomes() {
        synchronized (LOCK) {
            return new ArrayList<>(loadLocked().outcomes);
        }
    }

    public Set<String> listTombstones() {
        synchronized (LOCK) {
            return new LinkedHashSet<>(loadLocked().tombstones);
        }
    }

    public boolean isTombstoned(String planId) {
        if (planId == null) return false;
        synchronized (LOCK) {
            return loadLocked().tombstones.contains(planId);
        }
    }

    /** True while at least one plan is watching or firing (the foreground service must stay up). */
    public boolean hasActivePlans() {
        synchronized (LOCK) {
            for (StoredPlan p : loadLocked().plans.values()) {
                if (STATUS_WATCHING.equals(p.status) || STATUS_FIRING.equals(p.status)) return true;
            }
            return false;
        }
    }

    /** Plans left in "firing" by the given owner (e.g. "service" after a process crash mid-resume). */
    public List<StoredPlan> listFiringByOwner(String owner) {
        List<StoredPlan> out = new ArrayList<>();
        if (owner == null) return out;
        synchronized (LOCK) {
            for (StoredPlan p : loadLocked().plans.values()) {
                if (STATUS_FIRING.equals(p.status) && owner.equals(p.claimOwner)) {
                    out.add(p);
                }
            }
        }
        return out;
    }

    /**
     * Plans currently in "firing" whose claim is at least ageMs old (or missing claimedAt).
     * Pass null for ownerOrNull to match any owner.
     */
    public List<StoredPlan> listFiringOlderThan(String ownerOrNull, long ageMs) {
        List<StoredPlan> out = new ArrayList<>();
        synchronized (LOCK) {
            long now = clock.now();
            long threshold = Math.max(0L, ageMs);
            for (StoredPlan p : loadLocked().plans.values()) {
                if (!STATUS_FIRING.equals(p.status)) continue;
                if (ownerOrNull != null && !ownerOrNull.equals(p.claimOwner)) continue;
                if (p.claimedAt <= 0L || now - p.claimedAt >= threshold) {
                    out.add(p);
                }
            }
        }
        return out;
    }

    /**
     * Compact state payload returned by GridWatchNativePlugin.readResumeState():
     * {plans:[{planId,botId,status,note,lastWatchedAt}], outcomes:[...], serviceRunning}.
     */
    public String readStateJson(boolean serviceRunning) {
        synchronized (LOCK) {
            State s = loadLocked();
            try {
                JSONObject root = new JSONObject();
                JSONArray plansArr = new JSONArray();
                for (StoredPlan p : s.plans.values()) {
                    JSONObject o = new JSONObject();
                    o.put("planId", p.planId);
                    o.put("botId", p.botId == null ? "" : p.botId);
                    o.put("status", p.status);
                    o.put("note", p.note == null ? JSONObject.NULL : p.note);
                    o.put("lastWatchedAt", p.lastWatchedAt);
                    plansArr.put(o);
                }
                root.put("plans", plansArr);

                JSONArray outArr = new JSONArray();
                for (OutcomeRecord r : s.outcomes) outArr.put(r.toJson());
                root.put("outcomes", outArr);
                root.put("serviceRunning", serviceRunning);
                return root.toString();
            } catch (JSONException e) {
                throw new IllegalStateException("Failed to serialize resume state", e);
            }
        }
    }

    // ------------------------------------------------------------------ serialization & caps

    private State loadLocked() {
        State s = new State();
        String raw = storage.get();
        if (raw == null || raw.isEmpty()) return s;
        try {
            JSONObject root = new JSONObject(raw);
            JSONArray plansArr = root.optJSONArray("plans");
            if (plansArr != null) {
                for (int i = 0; i < plansArr.length(); i++) {
                    StoredPlan p = StoredPlan.fromJson(plansArr.optJSONObject(i));
                    if (p != null) s.plans.put(p.planId, p);
                }
            }
            JSONArray outArr = root.optJSONArray("outcomes");
            if (outArr != null) {
                for (int i = 0; i < outArr.length(); i++) {
                    OutcomeRecord r = OutcomeRecord.fromJson(outArr.optJSONObject(i));
                    if (r != null && r.id != null) s.outcomes.add(r);
                }
            }
            JSONArray tombArr = root.optJSONArray("tombstones");
            if (tombArr != null) {
                for (int i = 0; i < tombArr.length(); i++) {
                    if (!tombArr.isNull(i)) {
                        String id = tombArr.optString(i, "");
                        if (!id.isEmpty()) s.tombstones.add(id);
                    }
                }
            }
        } catch (JSONException ignored) {
            // Corrupt store starts fresh rather than crashing the service.
        }
        return s;
    }

    private boolean saveLocked(State s) {
        try {
            JSONObject root = new JSONObject();
            JSONArray plansArr = new JSONArray();
            for (StoredPlan p : s.plans.values()) plansArr.put(p.toJson());
            root.put("plans", plansArr);

            JSONArray outArr = new JSONArray();
            for (OutcomeRecord r : s.outcomes) outArr.put(r.toJson());
            root.put("outcomes", outArr);

            JSONArray tombArr = new JSONArray();
            for (String id : s.tombstones) tombArr.put(id);
            root.put("tombstones", tombArr);

            return storage.put(root.toString());
        } catch (JSONException e) {
            throw new IllegalStateException("Failed to serialize ResumePlanStore", e);
        }
    }

    private static void addTombstone(State s, String planId) {
        s.tombstones.remove(planId);
        s.tombstones.add(planId);
        while (s.tombstones.size() > MAX_TOMBSTONES) {
            Iterator<String> it = s.tombstones.iterator();
            it.next();
            it.remove();
        }
    }

    private static void trimOutcomes(State s) {
        if (s.outcomes.size() > MAX_OUTCOMES) {
            s.outcomes.subList(0, s.outcomes.size() - MAX_OUTCOMES).clear();
        }
    }

    private static boolean isValidStatus(String st) {
        return STATUS_WATCHING.equals(st)
            || STATUS_ASKING.equals(st)
            || STATUS_FIRING.equals(st)
            || STATUS_RESUMED.equals(st)
            || STATUS_FAILED.equals(st)
            || STATUS_STOPPED.equals(st);
    }

    private static boolean isClaimableStatus(String st) {
        return STATUS_WATCHING.equals(st)
            || STATUS_ASKING.equals(st)
            || STATUS_FAILED.equals(st)
            || STATUS_STOPPED.equals(st);
    }
}
