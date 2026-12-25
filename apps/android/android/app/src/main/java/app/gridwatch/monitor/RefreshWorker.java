package app.gridwatch.monitor;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * Background check (about every 15 minutes, Android's minimum): reads bots and prices with
 * read-only GETs, updates the widget snapshot, redraws the widgets, and nudges ResumeWatchService
 * as a watchdog if active resume plans exist. RefreshWorker itself never pauses or resumes.
 */
public class RefreshWorker extends Worker {

    static final String PERIODIC = "gridwatch-refresh";
    static final String ONCE = "gridwatch-refresh-now";

    public RefreshWorker(@NonNull Context ctx, @NonNull WorkerParameters params) {
        super(ctx, params);
    }

    private static Constraints net() {
        return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
    }

    public static void schedule(Context ctx) {
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(RefreshWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(net())
            .build();
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, req);
    }

    public static void runNow(Context ctx) {
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(RefreshWorker.class).setConstraints(net()).build();
        WorkManager.getInstance(ctx).enqueueUniqueWork(ONCE, ExistingWorkPolicy.REPLACE, req);
    }

    public static void cancel(Context ctx) {
        WorkManager.getInstance(ctx).cancelUniqueWork(PERIODIC);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        // Watchdog: restart the foreground resume watcher if active plans exist.
        try {
            ResumeWatchService.ensureRunning(ctx);
        } catch (Exception ignored) {
            // Never prevent the widget refresh from running.
        }
        String[] creds = KeyVault.load(ctx);
        if (creds == null) {
            GridWatchWidget.updateAll(ctx);
            return Result.success();
        }
        try {
            refresh(ctx, new PionexReadClient(creds[0], creds[1]));
            GridWatchWidget.updateAll(ctx);
            return Result.success();
        } catch (PionexReadClient.PionexException e) {
            // Bad or revoked key: don't hammer Pionex, just show the last data as stale.
            GridWatchWidget.updateAll(ctx);
            return Result.success();
        } catch (Exception e) {
            GridWatchWidget.updateAll(ctx);
            return Result.retry();
        }
    }

    static void refresh(Context ctx, PionexReadClient client) throws Exception {
        WidgetSnapshot snap = WidgetSnapshot.load(ctx);
        long now = System.currentTimeMillis();
        String today = WidgetSnapshot.localDate(now);
        // New day since the app last wrote and we haven't reset yet: today's profit starts from now.
        boolean appSawToday = snap.ts > 0 && WidgetSnapshot.localDate(snap.ts).equals(today);
        boolean rebase = !appSawToday && !today.equals(snap.baseDate);

        List<PionexReadClient.BotInfo> live = client.bots();
        Map<String, WidgetSnapshot.Bot> byId = new HashMap<>();
        for (WidgetSnapshot.Bot b : snap.bots) byId.put(b.id, b);
        Map<String, Double> prices = new HashMap<>();
        snap.bots.clear();
        for (PionexReadClient.BotInfo info : live) {
            WidgetSnapshot.Bot b = byId.get(info.id);
            if (b == null) {
                b = new WidgetSnapshot.Bot();
                b.id = info.id;
                b.precision = 4;
                b.dayStartGridProfit = info.gridProfit;
                b.dayStartGrids = info.completedGrids;
            }
            b.kind = info.kind;
            b.symbol = info.symbol;
            b.coinMargined = info.coinMargined;
            if (b.shortName == null || b.shortName.isEmpty()) b.shortName = info.symbol.split("_")[0];
            b.status = info.status;
            if (info.rows > 0) {
                b.lower = info.lower;
                b.upper = info.upper;
                b.rows = info.rows;
                b.gridMode = info.gridMode;
            }
            b.gridProfit = info.gridProfit;
            if (rebase) b.dayStartGridProfit = info.gridProfit;
            b.todayProfit = b.gridProfit != null && b.dayStartGridProfit != null
                ? b.gridProfit - b.dayStartGridProfit : null;
            if (info.completedGrids != null) b.completedGrids = info.completedGrids;
            if (rebase) b.dayStartGrids = b.completedGrids;
            b.gridsToday = b.completedGrids != null && b.dayStartGrids != null
                ? b.completedGrids - b.dayStartGrids : null;
            if (!prices.containsKey(info.symbol)) prices.put(info.symbol, client.lastPrice(info.symbol));
            Double p = prices.get(info.symbol);
            if (p != null) {
                b.price = p;
                if (rebase) {
                    b.dayLow = p;
                    b.dayHigh = p;
                } else {
                    if (b.dayLow == null || p < b.dayLow) b.dayLow = p;
                    if (b.dayHigh == null || p > b.dayHigh) b.dayHigh = p;
                }
            }
            // Paused while the app was closed: start the widget's counter at the nearest line.
            if (!"paused".equals(b.status)) b.pauseLine = null;
            else if (b.pauseLine == null && b.price != null && b.rows > 0 && b.lower != null && b.upper != null) {
                double c = GaugeRenderer.coord(b, b.price);
                b.pauseLine = (double) Math.max(0, Math.min(b.rows, Math.round(c)));
            }
            snap.bots.add(b);
        }
        if (rebase) snap.baseDate = today;
        snap.refreshedAt = now;
        snap.save(ctx);
        // Stoch RSI alerts (notify only). A failure here never stops the widget refresh.
        try {
            StochAlertWatcher.run(ctx, snap, client);
        } catch (Exception ignored) {
            // Try again next time.
        }
    }
}
