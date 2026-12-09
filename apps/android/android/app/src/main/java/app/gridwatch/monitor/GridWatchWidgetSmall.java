package app.gridwatch.monitor;

import android.content.Context;
import android.widget.RemoteViews;

/** 2×2 widget: equity, today's profit and a one-line status ("2 running · 1 paused"). */
public class GridWatchWidgetSmall extends GridWatchWidget {

    @Override
    protected int layout() {
        return R.layout.widget_small;
    }

    @Override
    protected void bindBots(Context ctx, RemoteViews v, WidgetSnapshot s, boolean stale) {
        int running = 0;
        int paused = 0;
        for (WidgetSnapshot.Bot b : s.bots) {
            if ("running".equals(b.status)) running++;
            else if ("paused".equals(b.status)) paused++;
        }
        String status = s.bots.isEmpty() ? "No bots yet"
            : running + " running" + (paused > 0 ? " · " + paused + " paused" : "");
        v.setTextViewText(R.id.status, status);
        v.setTextColor(R.id.status, paused > 0 ? GaugeRenderer.WARN : GaugeRenderer.UP);
    }
}
