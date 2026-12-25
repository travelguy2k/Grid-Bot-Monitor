package app.gridwatch.monitor;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

/** Local notifications for alerts and the background resume watcher. Tapping one opens the app. */
public final class Notifier {

    static final String CHANNEL = "alerts";
    static final String CHANNEL_RESUME_WATCH = "resume_watch";
    static final int ONGOING_NOTIFICATION_ID = 42;

    private Notifier() {}

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Alerts", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Stoch RSI, resume watcher, and other GridPilot alerts");
        nm.createNotificationChannel(ch);
    }

    static void ensureWatchChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL_RESUME_WATCH) != null) return;
        NotificationChannel ch = new NotificationChannel(
            CHANNEL_RESUME_WATCH,
            ctx.getString(R.string.resume_watch_channel_name),
            NotificationManager.IMPORTANCE_LOW
        );
        ch.setDescription(ctx.getString(R.string.resume_watch_channel_desc));
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    static Notification buildOngoingWatch(Context ctx, String title, String body) {
        ensureWatchChannel(ctx);
        Intent open = new Intent(ctx, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 2, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String safeTitle = title == null || title.isEmpty() ? "GridPilot watching bots" : title;
        String safeBody = body == null ? "" : body;
        return new NotificationCompat.Builder(ctx, CHANNEL_RESUME_WATCH)
            .setSmallIcon(R.drawable.ic_stat_gridwatch)
            .setContentTitle(safeTitle)
            .setContentText(safeBody)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setSilent(true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    static void updateOngoingWatch(Context ctx, String title, String body) {
        if (!allowed(ctx)) return;
        try {
            NotificationManagerCompat.from(ctx).notify(ONGOING_NOTIFICATION_ID, buildOngoingWatch(ctx, title, body));
        } catch (SecurityException ignored) {
            // Permission revoked; the foreground service continues running.
        }
    }

    public static boolean allowed(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return false;
        return NotificationManagerCompat.from(ctx).areNotificationsEnabled();
    }

    public static void show(Context ctx, String title, String body, String tag) {
        if (!allowed(ctx)) return;
        ensureChannel(ctx);
        Intent open = new Intent(ctx, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder nb = new NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_gridwatch)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(pi)
            .setAutoCancel(true);
        try {
            NotificationManagerCompat.from(ctx).notify(tag, 1, nb.build());
        } catch (SecurityException ignored) {
            // Permission revoked between the check and the post.
        }
    }
}
