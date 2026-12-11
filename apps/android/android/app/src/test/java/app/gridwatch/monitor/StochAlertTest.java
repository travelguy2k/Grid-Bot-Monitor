package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

/** Same numbers as packages/core (stochRsiSeries and checkStochAlert). */
public class StochAlertTest {

    private static double[] closes() {
        double[] c = new double[250];
        for (int i = 0; i < c.length; i++) c[i] = 100 + 10 * Math.sin(i / 7.0) + 3 * Math.sin(i / 2.3) + i * 0.05;
        return c;
    }

    @Test
    public void kMatchesTheTypeScriptCore() {
        double[] k = StochRsiCalc.kSeries(closes(), 14, 14, 3);
        assertTrue(Double.isNaN(k[28]));
        assertFalse(Double.isNaN(k[29]));
        assertEquals(4.730538923246536, k[30], 1e-9);
        assertEquals(9.418660445059617, k[31], 1e-9);
        assertEquals(21.29678690548478, k[33], 1e-9);
        assertEquals(62.69595220140269, k[40], 1e-9);
        assertEquals(0.0, k[200], 1e-9);
        assertEquals(1.355192643944064, k[249], 1e-9);
    }

    private static StochAlertWatcher.Rule rule(boolean all) {
        StochAlertWatcher.Rule r = new StochAlertWatcher.Rule();
        r.enabled = true;
        r.timeframes.add("5m");
        r.timeframes.add("15m");
        r.requireAll = all;
        return r;
    }

    private static Map<String, double[]> read(double k5, long t5, double k15, long t15) {
        Map<String, double[]> m = new HashMap<>();
        m.put("5m", new double[] {k5, t5});
        m.put("15m", new double[] {k15, t15});
        return m;
    }

    @Test
    public void firstReadingIsOnlyTheBaselineThenEntryAlertsOnce() {
        StochAlertWatcher.State s = new StochAlertWatcher.State();
        StochAlertWatcher.Rule r = rule(false);
        assertEquals(0, StochAlertWatcher.check(r, read(85, 1, 50, 1), s).size());
        assertEquals(0, StochAlertWatcher.check(r, read(86, 2, 50, 1), s).size());
        assertEquals(0, StochAlertWatcher.check(r, read(50, 3, 50, 1), s).size());
        List<StochAlertWatcher.Event> e = StochAlertWatcher.check(r, read(90, 4, 10, 2), s);
        assertEquals(2, e.size());
        assertEquals("ob", e.get(0).zone);
        assertEquals("os", e.get(1).zone);
        // Same candles again: nothing new.
        assertEquals(0, StochAlertWatcher.check(r, read(10, 4, 90, 2), s).size());
        String[] msg = StochAlertWatcher.describe("XRP", e.get(0));
        assertEquals("XRP Stoch RSI overbought (5m)", msg[0]);
        assertTrue(msg[1].startsWith("5m 90."));
    }

    @Test
    public void requireAllWaitsForEveryTimeframe() {
        StochAlertWatcher.State s = new StochAlertWatcher.State();
        StochAlertWatcher.Rule r = rule(true);
        assertEquals(0, StochAlertWatcher.check(r, read(50, 1, 50, 1), s).size());
        assertEquals(0, StochAlertWatcher.check(r, read(85, 2, 50, 1), s).size());
        List<StochAlertWatcher.Event> e = StochAlertWatcher.check(r, read(88, 3, 82, 2), s);
        assertEquals(1, e.size());
        assertEquals(2, e.get(0).timeframes.size());
        assertEquals(0, StochAlertWatcher.check(r, read(90, 4, 85, 3), s).size());
    }

    @Test
    public void stateSurvivesARoundTrip() {
        StochAlertWatcher.State s = new StochAlertWatcher.State();
        StochAlertWatcher.check(rule(false), read(85, 7, 15, 9), s);
        StochAlertWatcher.State t = StochAlertWatcher.State.parse(s.toJson());
        assertEquals("ob", t.zone.get("5m"));
        assertEquals(Long.valueOf(9), t.openTime.get("15m"));
    }
}
