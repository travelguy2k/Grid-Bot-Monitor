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

    static final String ACTION_REFRESH = "app.gridwatch.monitor.WIDGET_REFRESH";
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
            v.setImageViewBitmap(R.id.gauge, GaugeRenderer.draw(gaugeBot, (int) (170 * density), density, stale));
        }
        int[] rows = {R.id.bot1, R.id.bot2, R.id.bot3};
        for (int i = 0; i < rows.length; i++) {
            if (i < s.bots.size()) v.setTextViewText(rows[i], botLine(s.bots.get(i)));
            else v.setTextViewText(rows[i], i == 0 && s.bots.isEmpty() ? "No bots yet. Open GridWatch." : "");
        }
    }

    static CharSequence botLine(WidgetSnapshot.Bot b) {
        SpannableStringBuilder sb = new SpannableStringBuilder();
        int dotColor = "running".equals(b.status) ? GaugeRenderer.UP
            : "paused".equals(b.status) ? GaugeRenderer.WARN : GaugeRenderer.MUTED;
        append(sb, "● ", dotColor);
        append(sb, b.shortName == null ? b.symbol : b.shortName, GaugeRenderer.TEXT);
        if ("paused".equals(b.status)) append(sb, " PAUSED", GaugeRenderer.WARN);
        if (b.price != null) append(sb, "  " + GaugeRenderer.fmtPrice(b.price, b.precision), GaugeRenderer.MUTED);
        if (b.todayProfit != null) {
            append(sb, "  " + money(b.todayProfit, true), b.todayProfit >= 0 ? GaugeRenderer.UP : GaugeRenderer.DOWN);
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
