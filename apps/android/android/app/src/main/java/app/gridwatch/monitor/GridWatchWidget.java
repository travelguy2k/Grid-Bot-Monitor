package app.gridwatch.monitor;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.format.DateUtils;
import android.text.style.ForegroundColorSpan;
import android.widget.RemoteViews;
import java.util.Locale;

/**
 * 4×2 home-screen widget: equity, today's profit, a mini gauge for the first bot, and up to three
 * bots with their status. Display only: it reads the local snapshot, never calls a server, and can
 * never pause or resume. Tap opens the app; the ↻ button asks the background job to refresh now.
 */
public class GridWatchWidget extends AppWidgetProvider {

    static final String ACTION_REFRESH = "app.gridpilot.android.WIDGET_REFRESH";
    /** Older than this, the widget shows the data dimmed with its age. */
    static final long STALE_MS = 30 * 60 * 1000L;

    protected int layout() {
        return R.layout.widget_large;
    }

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) mgr.updateAppWidget(id, build(ctx));
    }

    @Override
    public void onEnabled(Context ctx) {
        if (KeyVault.has(ctx)) RefreshWorker.schedule(ctx);
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        super.onReceive(ctx, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) RefreshWorker.runNow(ctx);
    }

    /** Redraw every GridWatch widget on the home screen. */
    public static void updateAll(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        for (Class<? extends GridWatchWidget> cls : new Class[] {GridWatchWidget.class, GridWatchWidgetSmall.class}) {
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, cls));
            if (ids.length == 0) continue;
            try {
                GridWatchWidget w = cls.getDeclaredConstructor().newInstance();
                for (int id : ids) mgr.updateAppWidget(id, w.build(ctx));
            } catch (Exception ignored) {
                // A widget that fails to draw keeps its previous content.
            }
        }
    }

    protected RemoteViews build(Context ctx) {
        WidgetSnapshot s = WidgetSnapshot.load(ctx);
        RemoteViews v = new RemoteViews(ctx.getPackageName(), layout());
        long updated = Math.max(s.ts, s.refreshedAt);
        boolean stale = updated == 0 || System.currentTimeMillis() - updated > STALE_MS;

        v.setTextViewText(R.id.equity, s.equity == null ? "—" : money(s.equity, false));
        Double today = s.todayGridProfit();
        v.setTextViewText(R.id.today, today == null ? "today —" : money(today, true) + " today");
        v.setTextColor(R.id.today, today == null ? GaugeRenderer.MUTED : today >= 0 ? GaugeRenderer.UP : GaugeRenderer.DOWN);
        v.setTextViewText(R.id.updated, updated == 0 ? "Open the app"
            : DateUtils.getRelativeTimeSpanString(updated, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS));
        v.setTextColor(R.id.updated, stale ? GaugeRenderer.WARN : GaugeRenderer.MUTED);
        v.setFloat(R.id.content, "setAlpha", stale ? 0.55f : 1f);

        bindBots(ctx, v, s, stale);

        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        v.setOnClickPendingIntent(R.id.root,
            PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        Intent refresh = new Intent(ctx, getClass()).setAction(ACTION_REFRESH);
        v.setOnClickPendingIntent(R.id.refresh,
            PendingIntent.getBroadcast(ctx, 1, refresh, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        return v;
    }

    protected void bindBots(Context ctx, RemoteViews v, WidgetSnapshot s, boolean stale) {
        float density = ctx.getResources().getDisplayMetrics().density;
        WidgetSnapshot.Bot gaugeBot = null;
        for (WidgetSnapshot.Bot b : s.bots) {
            if (b.rows > 0 && b.price != null) {
                gaugeBot = b;
                break;
            }
        }
        if (gaugeBot != null) {
            v.setImageViewBitmap(R.id.gauge, GaugeRenderer.draw(gaugeBot, (int) (240 * density), density, stale));
        }
        // Paused: show the centered paused counter; otherwise show the centered gauge + daily H/L line.
        WidgetSnapshot.Bot pausedBot = null;
        for (WidgetSnapshot.Bot b : s.bots) {
            if ("paused".equals(b.status) && b.pauseLine != null && b.price != null && b.rows > 0) {
                pausedBot = b;
                break;
            }
        }
        if (hasPausedBox()) {
            boolean showPaused = pausedBot != null;
            boolean showGauge = !showPaused && gaugeBot != null;
            if (showPaused) bindPaused(v, pausedBot);
            v.setViewVisibility(R.id.paused_box, showPaused ? android.view.View.VISIBLE : android.view.View.GONE);
            v.setViewVisibility(R.id.gauge, showGauge ? android.view.View.VISIBLE : android.view.View.GONE);
            v.setViewVisibility(R.id.bot_list, !showPaused && !showGauge ? android.view.View.VISIBLE : android.view.View.GONE);
            WidgetSnapshot.Bot rangeBot = pausedBot != null ? pausedBot : gaugeBot != null ? gaugeBot : (!s.bots.isEmpty() ? s.bots.get(0) : null);
            boolean hasRange = rangeBot != null && rangeBot.dayLow != null && rangeBot.dayHigh != null && rangeBot.price != null;
            v.setViewVisibility(R.id.day_range, hasRange ? android.view.View.VISIBLE : android.view.View.GONE);
            if (hasRange) {
                v.setImageViewBitmap(R.id.day_range, GaugeRenderer.drawDayRange(rangeBot, (int) (300 * density), density, stale));
            }
        }
        int[] rows = {R.id.bot1, R.id.bot2, R.id.bot3};
        for (int i = 0; i < rows.length; i++) {
            if (i < s.bots.size()) v.setTextViewText(rows[i], botLine(s.bots.get(i)));
            else v.setTextViewText(rows[i], i == 0 && s.bots.isEmpty() ? "No bots yet. Open GridPilot." : "");
        }
    }

    /** Only the 4×2 layout has the paused box. */
    protected boolean hasPausedBox() {
        return true;
    }

    static void bindPaused(RemoteViews v, WidgetSnapshot.Bot b) {
        double c = GaugeRenderer.coord(b, b.price);
        int ref = (int) Math.round(b.pauseLine);
        int up = Math.max(0, (int) Math.floor(c - ref + 1e-9));
        int down = Math.max(0, (int) Math.floor(ref - c + 1e-9));
        int sells = Math.min(up, b.rows - ref);
        int buys = Math.min(down, ref);
        String name = b.shortName == null ? b.symbol : b.shortName;
        v.setTextViewText(R.id.paused_title, name + " PAUSED");
        int n = sells > 0 ? sells : buys;
        v.setTextViewText(R.id.paused_count, sells > 0 ? "↑" + n : buys > 0 ? "↓" + n : "0");
        v.setTextColor(R.id.paused_count, sells > 0 ? GaugeRenderer.UP : buys > 0 ? GaugeRenderer.DOWN : GaugeRenderer.TEXT);
        String hint;
        if (sells > 0) {
            long grids = (long) sells * (sells + 1) / 2;
            hint = "Resume now ≈ " + grids + " grid" + (grids == 1 ? "" : "s") + " (vs " + sells + " running)";
        } else if (buys > 0) {
            hint = buys + " buy" + (buys == 1 ? "" : "s") + " waiting at about " + GaugeRenderer.fmtPrice(b.price, b.precision);
        } else {
            hint = "Within one grid of the pause";
        }
        v.setTextViewText(R.id.paused_hint, hint);
    }

    static CharSequence botLine(WidgetSnapshot.Bot b) {
        SpannableStringBuilder sb = new SpannableStringBuilder();
        int dotColor = "running".equals(b.status) ? GaugeRenderer.UP
            : "paused".equals(b.status) ? GaugeRenderer.WARN : GaugeRenderer.MUTED;
        append(sb, "● ", dotColor);
        append(sb, b.shortName == null ? b.symbol : b.shortName, GaugeRenderer.TEXT);
        if ("paused".equals(b.status)) append(sb, " PAUSED", GaugeRenderer.WARN);
        if (b.price != null) append(sb, "  " + GaugeRenderer.fmtPrice(b.price, b.precision), GaugeRenderer.MUTED);
        Double todayUsd = b.todayProfitUsd();
        if (todayUsd != null) {
            append(sb, "  " + money(todayUsd, true), todayUsd >= 0 ? GaugeRenderer.UP : GaugeRenderer.DOWN);
        }
        return sb;
    }

    static void append(SpannableStringBuilder sb, String text, int color) {
        int start = sb.length();
        sb.append(text);
        sb.setSpan(new ForegroundColorSpan(color), start, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }

    static String money(double v, boolean signed) {
        String s = String.format(Locale.US, "%,.2f", Math.abs(v));
        if (!signed) return "$" + s;
        return (v >= 0 ? "+$" : "−$") + s;
    }
}
