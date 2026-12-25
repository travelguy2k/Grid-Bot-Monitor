package app.gridwatch.monitor;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import java.io.IOException;
import java.util.List;

/**
 * Foreground service shell (foregroundServiceType=specialUse) around ResumeWatchEngine.
 * Watches device-side resume plans while the phone sleeps and sends allowlisted resume requests
 * when triggered. Stops itself cleanly once no plan is watching or firing.
 */
public class ResumeWatchService extends Service {

    private static final String WAKE_LOCK_TAG = "gridwatch:resume_watch";
    private static final long WAKE_LOCK_TIMEOUT_MS = 10 * 60_000L;
    private static final int RUNTIME_ERROR_NOTIFY_THRESHOLD = 5;
    private static final long RUNTIME_ERROR_RETRY_MS = 30_000L;
    private static final long STOP_RETRY_SLEEP_MS = 100L;

    private static final Object SERVICE_LOCK = new Object();
    private static volatile ResumeWatchService runningInstance;
    private static boolean startBlockedNotified;

    private final Object waitLock = new Object();
    private final Object wakeLockGuard = new Object();

    private ResumePlanStore store;
    private ResumeWatchEngine engine;
    private PowerManager.WakeLock wakeLock;
    private Thread worker;

    private int latestStartId;
    private boolean stopping;
    private boolean destroyed;
    private boolean wakeRequested;

    private String lastNotifTitle;
    private String lastNotifBody;

    /** True while an active instance of this service is running. */
    public static boolean isRunning() {
        synchronized (SERVICE_LOCK) {
            return runningInstance != null
                && !runningInstance.destroyed
                && !runningInstance.stopping
                && runningInstance.worker != null;
        }
    }

    /** Wakes the background loop immediately if the service is running. */
    public static void wakeIfRunning() {
        ResumeWatchService svc;
        synchronized (SERVICE_LOCK) {
            svc = runningInstance;
        }
        if (svc != null) svc.wakeLoop();
    }

    /**
     * Starts the foreground service if at least one plan is watching or firing, or wakes it if
     * already running. Stops it if no active plans remain.
     */
    public static void ensureRunning(Context ctx) {
        if (ctx == null) return;
        Context appCtx = ctx.getApplicationContext();
        ResumePlanStore s = PrefsResumeStorage.openStore(appCtx);
        if (!s.hasActivePlans()) {
            stopIfRunning(appCtx);
            return;
        }
        synchronized (SERVICE_LOCK) {
            ResumeWatchService svc = runningInstance;
            if (svc != null && !svc.stopping && !svc.destroyed && svc.worker != null) {
                svc.wakeLoop();
                return;
            }
        }
        Intent intent = new Intent(appCtx, ResumeWatchService.class);
        try {
            ContextCompat.startForegroundService(appCtx, intent);
        } catch (IllegalStateException | SecurityException e) {
            // Android 12+ throws ForegroundServiceStartNotAllowedException (subclass of IllegalStateException).
            notifyStartBlockedOnce(appCtx);
        }
    }

    /** Wakes the service so its loop can stop cleanly under SERVICE_LOCK if no active plans remain. */
    public static void stopIfRunning(Context ctx) {
        wakeIfRunning();
    }

    private static void notifyStartBlockedOnce(Context ctx) {
        boolean shouldNotify;
        synchronized (SERVICE_LOCK) {
            shouldNotify = !startBlockedNotified;
            startBlockedNotified = true;
        }
        if (shouldNotify) {
            Notifier.show(
                ctx.getApplicationContext(),
                "Open GridPilot to keep watching",
                "Android blocked background start. Open GridPilot so your resume plan keeps watching.",
                "resume_fgs_blocked"
            );
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Context appCtx = getApplicationContext();
        this.store = PrefsResumeStorage.openStore(appCtx);
        this.engine = buildEngine(appCtx, store);
        PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            this.wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG);
            this.wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Must enter foreground immediately on every start, including null-intent sticky restarts.
        ResumeWatchEngine.OngoingSummary summary = ResumeWatchEngine.formatOngoingSummary(store.listPlans());
        String title = summary != null ? summary.title : "GridPilot watching bots";
        String body = summary != null ? summary.body : "Checking resume plans…";
        lastNotifTitle = title;
        lastNotifBody = body;
        try {
            startForegroundCompat(Notifier.buildOngoingWatch(this, title, body));
        } catch (IllegalStateException | SecurityException e) {
            // Android 12+ can block foreground start on a sticky background restart; never crash.
            if (store.hasActivePlans()) {
                notifyStartBlockedOnce(this);
            }
            Thread oldWorker;
            synchronized (SERVICE_LOCK) {
                stopping = true;
                oldWorker = worker;
                worker = null;
                if (runningInstance == this) runningInstance = null;
            }
            stopWorker(oldWorker);
            releaseWakeLock();
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        Thread oldWorker = null;
        boolean hasActive;
        synchronized (SERVICE_LOCK) {
            latestStartId = startId;
            stopping = false;
            destroyed = false;
            runningInstance = this;
            startBlockedNotified = false;

            hasActive = store.hasActivePlans();
            if (!hasActive) {
                stopping = true;
                oldWorker = worker;
                worker = null;
                releaseWakeLock();
                if (stopSelfResult(startId)) {
                    runningInstance = null;
                }
            } else {
                acquireWakeLock();
                ensureWorkerStartedLocked();
            }
        }
        if (!hasActive) {
            stopWorker(oldWorker);
            return START_NOT_STICKY;
        }
        wakeLoop();
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Keep watching when the user swipes the app away from recents (android:stopWithTask="false").
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onTimeout(int startId) {
        handleTimeout(startId);
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        handleTimeout(startId);
    }

    private void handleTimeout(int startId) {
        Thread oldWorker;
        synchronized (SERVICE_LOCK) {
            stopping = true;
            oldWorker = worker;
            worker = null;
            if (runningInstance == this) runningInstance = null;
        }
        releaseWakeLock();
        stopWorker(oldWorker);
        stopSelf(startId);
    }

    @Override
    public void onDestroy() {
        Thread oldWorker;
        synchronized (SERVICE_LOCK) {
            destroyed = true;
            stopping = true;
            oldWorker = worker;
            worker = null;
            if (runningInstance == this) runningInstance = null;
        }
        stopWorker(oldWorker);
        releaseWakeLock();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ foreground & wakelock

    private void startForegroundCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                Notifier.ONGOING_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            );
        } else {
            startForeground(Notifier.ONGOING_NOTIFICATION_ID, notification);
        }
    }

    private void acquireWakeLock() {
        synchronized (wakeLockGuard) {
            if (wakeLock != null) {
                try {
                    wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
                } catch (RuntimeException ignored) {
                    // Best effort if system restricts wake lock.
                }
            }
        }
    }

    private void releaseWakeLock() {
        synchronized (wakeLockGuard) {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (RuntimeException ignored) {
                    // Already released.
                }
            }
        }
    }

    // ------------------------------------------------------------------ background loop

    private void ensureWorkerStartedLocked() {
        if (worker != null && worker.isAlive()) return;
        worker = new Thread(this::runLoop, "ResumeWatchLoop");
        worker.start();
    }

    private void wakeLoop() {
        synchronized (waitLock) {
            wakeRequested = true;
            waitLock.notifyAll();
        }
    }

    private void stopWorker(Thread t) {
        if (t == null) return;
        wakeLoop();
        t.interrupt();
    }

    private boolean shouldStopLoop() {
        synchronized (SERVICE_LOCK) {
            return destroyed || stopping || worker != Thread.currentThread();
        }
    }

    private void runLoop() {
        try {
            runLoopBody();
        } finally {
            synchronized (SERVICE_LOCK) {
                if (worker == Thread.currentThread()) {
                    worker = null;
                    if (!stopping && !destroyed && runningInstance == this) {
                        stopping = true;
                        runningInstance = null;
                    }
                }
            }
        }
    }

    private void runLoopBody() {
        engine.initStartupRecovery();
        int consecutiveRuntimeErrors = 0;
        boolean runtimeErrorNotified = false;
        while (!shouldStopLoop()) {
            acquireWakeLock();
            ResumeWatchEngine.StepResult result;
            try {
                result = engine.step();
                consecutiveRuntimeErrors = 0;
                runtimeErrorNotified = false;
            } catch (RuntimeException e) {
                // Unexpected runtime error must not silently leave plans unwatched forever.
                consecutiveRuntimeErrors++;
                long retryDelayMs = ResumeWatchEngine.FAST_LOOP_MS;
                if (consecutiveRuntimeErrors >= RUNTIME_ERROR_NOTIFY_THRESHOLD) {
                    retryDelayMs = RUNTIME_ERROR_RETRY_MS;
                    if (!runtimeErrorNotified) {
                        runtimeErrorNotified = true;
                        Notifier.show(
                            this,
                            "GridPilot background watch error",
                            "GridPilot can't watch your resume plan. Open the app.",
                            "resume_loop_error"
                        );
                    }
                }
                if (!sleepQuietly(retryDelayMs)) return;
                continue;
            }

            if (!result.hasActivePlans) {
                boolean retryPendingStart = false;
                synchronized (SERVICE_LOCK) {
                    if (destroyed || worker != Thread.currentThread()) return;
                    // Re-check under SERVICE_LOCK so a plan synced while stopping keeps the service alive.
                    if (store.hasActivePlans()) {
                        continue;
                    }
                    int idToStop = latestStartId;
                    stopping = true;
                    releaseWakeLock();
                    if (stopSelfResult(idToStop)) {
                        if (runningInstance == this) runningInstance = null;
                        if (worker == Thread.currentThread()) worker = null;
                        return;
                    }
                    // A newer onStartCommand arrived before stopSelfResult ran: keep watching.
                    stopping = false;
                    acquireWakeLock();
                    retryPendingStart = true;
                }
                if (retryPendingStart && !sleepQuietly(STOP_RETRY_SLEEP_MS)) return;
                continue;
            }

            if (result.ongoingTitle != null && result.ongoingBody != null
                    && (!result.ongoingTitle.equals(lastNotifTitle)
                        || !result.ongoingBody.equals(lastNotifBody))) {
                lastNotifTitle = result.ongoingTitle;
                lastNotifBody = result.ongoingBody;
                Notifier.updateOngoingWatch(this, result.ongoingTitle, result.ongoingBody);
            }

            if (!sleepQuietly(result.nextDelayMs)) return;
        }
    }

    private boolean sleepQuietly(long delayMs) {
        if (delayMs <= 0L) return !shouldStopLoop();
        long deadline = System.currentTimeMillis() + delayMs;
        synchronized (waitLock) {
            while (!wakeRequested && !shouldStopLoop()) {
                long remaining = deadline - System.currentTimeMillis();
                if (remaining <= 0L) break;
                try {
                    waitLock.wait(remaining);
                } catch (InterruptedException e) {
                    if (shouldStopLoop()) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                    break;
                }
            }
            wakeRequested = false;
        }
        return !shouldStopLoop();
    }

    // ------------------------------------------------------------------ engine wiring

    private static ResumeWatchEngine buildEngine(Context appCtx, ResumePlanStore store) {
        final ResumeHttpUrlConnection http = new ResumeHttpUrlConnection();
        final PionexReadClient publicMarket = new PionexReadClient("", "");

        ResumeWatchEngine.MarketData marketData = new ResumeWatchEngine.MarketData() {
            @Override
            public Double lastPrice(String symbol) throws IOException {
                return publicMarket.lastPrice(symbol);
            }

            @Override
            public List<ResumeRules.Candle> klines(String symbol, String timeframe, int limit, long now)
                    throws IOException {
                long tfMs = ResumeWatchEngine.intervalMs(timeframe);
                return publicMarket.klinesCandles(
                    symbol,
                    ResumeWatchEngine.pionexInterval(timeframe),
                    limit,
                    tfMs,
                    now
                );
            }

            @Override
            public String botStatus(String botId) throws IOException {
                String[] creds = KeyVault.load(appCtx);
                if (creds == null) {
                    throw new ResumeClient.ApiException("NO_KEY", "Missing Pionex API credentials", 0);
                }
                ResumeClient rc = new ResumeClient(creds[0], creds[1], http);
                return rc.status(botId);
            }
        };

        ResumeWatchEngine.Executor executor = botId -> {
            String[] creds = KeyVault.load(appCtx);
            if (creds == null) {
                return ResumeExecutor.Outcome.failed("Missing Pionex API credentials", "NO_KEY", 0, 0);
            }
            ResumeClient rc = new ResumeClient(creds[0], creds[1], http);
            return new ResumeExecutor(rc).execute(botId);
        };

        ResumeWatchEngine.Credentials credentials = () -> KeyVault.has(appCtx);
        ResumeWatchEngine.WatchNotifier notifier = (title, body, tag) -> Notifier.show(appCtx, title, body, tag);

        return new ResumeWatchEngine(store, marketData, executor, credentials, System::currentTimeMillis, notifier);
    }
}
