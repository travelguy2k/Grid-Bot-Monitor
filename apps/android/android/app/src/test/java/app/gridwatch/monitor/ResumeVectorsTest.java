package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

/**
 * Runs every shared vector in packages/core/test/vectors/resume-vectors.json against ResumeRules,
 * plus tracker serialization round-trips and StochRsiCalc %D checks.
 */
public class ResumeVectorsTest {

    private static JSONObject loadVectors() throws IOException, JSONException {
        File dir = new File(System.getProperty("user.dir")).getAbsoluteFile();
        File found = null;
        while (dir != null) {
            File candidate = new File(dir, "packages/core/test/vectors/resume-vectors.json");
            if (candidate.isFile()) {
                found = candidate;
                break;
            }
            dir = dir.getParentFile();
        }
        if (found == null) {
            throw new AssertionError("Could not find packages/core/test/vectors/resume-vectors.json from "
                + System.getProperty("user.dir"));
        }
        String raw = new String(Files.readAllBytes(found.toPath()), StandardCharsets.UTF_8);
        return new JSONObject(raw);
    }

    @Test
    public void evaluatePlanMatchesEveryVector() throws Exception {
        JSONArray cases = loadVectors().getJSONArray("evaluatePlan");
        assertTrue("Expected evaluatePlan vectors", cases.length() > 0);
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            ResumeRules.ResumePlan plan = ResumeRules.ResumePlan.fromJson(c.getJSONObject("plan"));
            ResumeRules.PlanInputs inputs = ResumeRules.PlanInputs.fromJson(c.getJSONObject("inputs"));
            JSONObject exp = c.getJSONObject("expected");

            ResumeRules.PlanDecision actual = ResumeRules.evaluatePlan(plan, inputs);
            assertDecisionMatches(name, exp, actual);

            // Also verify ResumePlan JSON round-trip preserves exact evaluation semantics.
            ResumeRules.ResumePlan roundTripped = ResumeRules.ResumePlan.fromJson(new JSONObject(plan.toJson().toString()));
            assertDecisionMatches(name + " (round-trip)", exp, ResumeRules.evaluatePlan(roundTripped, inputs));
        }
    }

    private static void assertDecisionMatches(String name, JSONObject exp, ResumeRules.PlanDecision actual) {
        assertEquals(name + " action", ResumeRules.optStringOrNull(exp, "action"), actual.action);
        if (exp.has("reason") && !exp.isNull("reason")) {
            assertEquals(name + " reason", ResumeRules.optStringOrNull(exp, "reason"), actual.reason);
        } else {
            assertNull(name + " reason", actual.reason);
        }
        if (exp.has("outcome") && !exp.isNull("outcome")) {
            assertEquals(name + " outcome", ResumeRules.optStringOrNull(exp, "outcome"), actual.outcome);
        } else {
            assertNull(name + " outcome", actual.outcome);
        }
    }

    @Test
    public void priceWatcherMatchesEveryVector() throws Exception {
        JSONArray cases = loadVectors().getJSONArray("priceWatcher");
        assertTrue("Expected priceWatcher vectors", cases.length() > 0);
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            double up = ResumeRules.optDoubleOrNaN(c, "up");
            double down = ResumeRules.optDoubleOrNaN(c, "down");
            ResumeRules.AntiWick aw = ResumeRules.AntiWick.fromJson(c.getJSONObject("antiWick"));
            ResumeRules.PriceTriggerWatcher watcher = new ResumeRules.PriceTriggerWatcher(up, down, aw);

            JSONArray events = c.getJSONArray("events");
            JSONArray expected = c.getJSONArray("expected");
            assertEquals(name + " length", expected.length(), events.length());
            for (int j = 0; j < events.length(); j++) {
                JSONObject ev = events.getJSONObject(j);
                String type = ev.getString("type");
                String got;
                if ("price".equals(type)) {
                    got = watcher.onPrice(ev.getDouble("price"), ev.getLong("ts"));
                } else if ("candle".equals(type)) {
                    got = watcher.onCandleClose(ev.getDouble("close"), ev.getBoolean("closed"));
                } else {
                    throw new AssertionError("Unknown event type: " + type);
                }
                String want = expected.isNull(j) ? null : expected.getString(j);
                assertEquals(name + " event[" + j + "]", want, got);
                assertEquals(name + " satisfied[" + j + "]", want != null, watcher.isSatisfied());
            }
        }
    }

    @Test
    public void stochTrackerMatchesEveryVectorAndSurvivesJsonRoundTrip() throws Exception {
        JSONArray cases = loadVectors().getJSONArray("stochTracker");
        assertTrue("Expected stochTracker vectors", cases.length() > 0);
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            ResumeRules.StochTriggerConfig cfg = ResumeRules.StochTriggerConfig.fromJson(c.getJSONObject("config"));
            ResumeRules.Levels levels = ResumeRules.Levels.fromJson(c.getJSONObject("levels"));
            JSONArray obs = c.getJSONArray("observations");
            JSONArray expected = c.getJSONArray("expected");
            String finalState = c.getString("finalState");
            assertEquals(name + " length", expected.length(), obs.length());

            // Pass 1: continuous in-memory tracker.
            ResumeRules.StochConditionTracker direct = new ResumeRules.StochConditionTracker(cfg, levels);
            for (int j = 0; j < obs.length(); j++) {
                ResumeRules.StochObservation o = ResumeRules.StochObservation.fromJson(obs.getJSONObject(j));
                assertEquals(name + " obs[" + j + "]", expected.getBoolean(j), direct.observe(o));
            }
            assertEquals(name + " finalState", finalState, direct.armState());
            assertEquals(name + " satisfied", "fired".equals(finalState), direct.isSatisfied());

            // Pass 2: serialize to JSON and deserialize after every single observation.
            ResumeRules.StochConditionTracker persisted = new ResumeRules.StochConditionTracker(cfg, levels);
            for (int j = 0; j < obs.length(); j++) {
                ResumeRules.StochObservation o = ResumeRules.StochObservation.fromJson(obs.getJSONObject(j));
                assertEquals(name + " persisted obs[" + j + "]", expected.getBoolean(j), persisted.observe(o));
                String json = persisted.toJson().toString();
                persisted = ResumeRules.StochConditionTracker.fromJson(cfg, levels, new JSONObject(json));
            }
            assertEquals(name + " persisted finalState", finalState, persisted.armState());
            assertEquals(name + " persisted satisfied", "fired".equals(finalState), persisted.isSatisfied());
        }
    }

    @Test
    public void crossedDuringGapMatchesEveryVector() throws Exception {
        JSONArray cases = loadVectors().getJSONArray("crossedDuringGap");
        assertTrue("Expected crossedDuringGap vectors", cases.length() > 0);
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            double up = ResumeRules.optDoubleOrNaN(c, "up");
            double down = ResumeRules.optDoubleOrNaN(c, "down");
            JSONArray rawCandles = c.getJSONArray("candles");
            List<ResumeRules.Candle> candles = new ArrayList<>();
            for (int j = 0; j < rawCandles.length(); j++) {
                JSONObject cj = rawCandles.getJSONObject(j);
                candles.add(new ResumeRules.Candle(cj.getDouble("high"), cj.getDouble("low")));
            }
            String want = c.isNull("expected") ? null : c.getString("expected");
            assertEquals(name, want, ResumeRules.crossedDuringGap(up, down, candles));
        }
    }

    @Test
    public void stochRsiCalcDSeriesMatchesSmaOfK() {
        double[] closes = new double[250];
        for (int i = 0; i < closes.length; i++) {
            closes[i] = 100 + 10 * Math.sin(i / 7.0) + 3 * Math.sin(i / 2.3) + i * 0.05;
        }
        double[][] kd = StochRsiCalc.kdSeries(closes, 14, 14, 3, 3);
        double[] k = kd[0];
        double[] d = kd[1];
        double[] dOnly = StochRsiCalc.dSeries(k, 3);
        assertEquals(closes.length, k.length);
        assertEquals(closes.length, d.length);
        assertTrue(Double.isNaN(d[30]));
        assertFalse(Double.isNaN(d[31]));
        for (int i = 31; i < closes.length; i++) {
            double expected = (k[i - 2] + k[i - 1] + k[i]) / 3.0;
            assertEquals("d[" + i + "]", expected, d[i], 1e-12);
            assertEquals("dSeries[" + i + "]", expected, dOnly[i], 1e-12);
        }
        double[] last = StochRsiCalc.lastKd(closes, 14, 14, 3, 3);
        assertEquals(k[closes.length - 1], last[0], 1e-12);
        assertEquals(d[closes.length - 1], last[1], 1e-12);
    }
}
