package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

/** Same cases as packages/core/test/edgeAlert.test.ts, plus status changes. */
public class BotAlertTest {

    private static WidgetSnapshot.Bot bot(String status, double price, String mode) {
        WidgetSnapshot.Bot b = new WidgetSnapshot.Bot();
        b.id = "b1";
        b.shortName = "XRP";
        b.status = status;
        b.price = price;
        b.lower = 2.0;
        b.upper = 3.0;
        b.rows = 10;
        b.gridMode = mode;
        return b;
    }

    @Test
    public void zonesMatchTheTypeScriptCore() {
        assertEquals("in", BotAlertWatcher.zone(bot("running", 2.5, "arithmetic"), 2.5, 2));
        assertEquals("near_low", BotAlertWatcher.zone(bot("running", 2.15, "arithmetic"), 2.15, 2));
        assertEquals("near_high", BotAlertWatcher.zone(bot("running", 2.85, "arithmetic"), 2.85, 2));
        assertEquals("out_low", BotAlertWatcher.zone(bot("running", 1.99, "arithmetic"), 1.99, 2));
        assertEquals("out_high", BotAlertWatcher.zone(bot("running", 3.01, "arithmetic"), 3.01, 2));
        assertEquals("in", BotAlertWatcher.zone(bot("running", 2.15, "arithmetic"), 2.15, 0));
        assertEquals("near_low", BotAlertWatcher.zone(bot("running", 2.05, "inverse"), 2.05, 2));
        assertEquals("near_high", BotAlertWatcher.zone(bot("running", 2.95, "inverse"), 2.95, 2));
    }

    @Test
    public void edgeDueMatchesTheTypeScriptCore() {
        assertFalse(BotAlertWatcher.edgeDue(null, "near_low"));
        assertTrue(BotAlertWatcher.edgeDue("in", "near_low"));
        assertFalse(BotAlertWatcher.edgeDue("near_low", "near_low"));
        assertTrue(BotAlertWatcher.edgeDue("near_low", "out_low"));
        assertFalse(BotAlertWatcher.edgeDue("out_low", "near_low"));
        assertFalse(BotAlertWatcher.edgeDue("near_low", "in"));
    }

    private static List<BotAlertWatcher.Alert> run(Map<String, String> state, WidgetSnapshot.Bot... bots) {
        BotAlertWatcher.Rule r = new BotAlertWatcher.Rule();
        r.enabled = true;
        r.nearEdgeLines = 2;
        List<WidgetSnapshot.Bot> list = new ArrayList<>();
        for (WidgetSnapshot.Bot b : bots) list.add(b);
        return BotAlertWatcher.check(r, list, state);
    }

    @Test
    public void firstSightingIsABaselineThenChangesAlertOnce() {
        Map<String, String> st = new HashMap<>();
        assertEquals(0, run(st, bot("running", 2.5, "arithmetic")).size());
        List<BotAlertWatcher.Alert> a = run(st, bot("running", 2.15, "arithmetic"));
        assertEquals(1, a.size());
        assertEquals("XRP near bottom of grid", a.get(0).title);
        assertEquals("Price 2.150, 1.5 lines above the lowest line 2.000.", a.get(0).body);
        assertEquals(0, run(st, bot("running", 2.12, "arithmetic")).size());
        // Pausing on the way is not a settled state: no alert until it's actually paused.
        assertEquals(0, run(st, bot("pausing", 2.12, "arithmetic")).size());
        a = run(st, bot("paused", 2.12, "arithmetic"));
        assertEquals(1, a.size());
        assertEquals("XRP bot paused", a.get(0).title);
        a = run(st, bot("running", 2.5, "arithmetic"));
        assertEquals("XRP bot running again", a.get(0).title);
        a = run(st);
        assertEquals(1, a.size());
        assertEquals("XRP bot stopped", a.get(0).title);
        assertTrue(st.isEmpty());
    }
}
