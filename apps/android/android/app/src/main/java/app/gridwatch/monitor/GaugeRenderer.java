package app.gridwatch.monitor;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;
import java.util.Locale;

/**
 * Draws the widget's mini grid gauge as a bitmap, matching the app's gauge: three grid lines,
 * buy line at the left end (green), the current grid line at the top, sell line at the right end
 * (red), a pointer at the price, the stretch from the pointer to the nearer end tinted, and
 * today's completed grid count in the centre. Static: it only redraws when the widget does.
 * The widget keeps no history, so the current line is the grid line nearest the price.
 */
public final class GaugeRenderer {

    static final int UP = Color.rgb(0x16, 0xc7, 0x84);
    static final int DOWN = Color.rgb(0xea, 0x39, 0x43);
    static final int UP_VIVID = Color.rgb(0x00, 0xff, 0x8c);
    static final int DOWN_VIVID = Color.rgb(0xff, 0x1a, 0x3c);
    static final int TEXT = Color.rgb(0xe6, 0xe8, 0xee);
    static final int MUTED = Color.rgb(0x8a, 0x90, 0xa2);
    static final int TRACK = Color.rgb(0x26, 0x2b, 0x36);
    static final int WARN = Color.rgb(0xf5, 0xa5, 0x24);

    private GaugeRenderer() {}

    static double coordinate(double lower, double upper, int rows, boolean geometric, double price) {
        if (geometric && lower > 0 && upper > 0 && price > 0) {
            double ratio = Math.pow(upper / lower, 1.0 / rows);
            return Math.log(price / lower) / Math.log(ratio);
        }
        return (price - lower) / ((upper - lower) / rows);
    }

    /** Coin-margined grid shown in USDT per coin: lines are even in 1/price (see core grid/levels.ts). */
    static double invCoordinate(double lower, double upper, int rows, double price) {
        double hi = 1 / lower;
        double lo = 1 / upper;
        return (hi - 1 / price) * rows / (hi - lo);
    }

    static double invLevel(double lower, double upper, int rows, int i) {
        double hi = 1 / lower;
        double lo = 1 / upper;
        return 1 / (hi - (hi - lo) * i / rows);
    }

    /** Grid coordinate of a price for this bot (0 = lower, rows = upper). */
    static double coord(WidgetSnapshot.Bot b, double price) {
        boolean inv = "inverse".equals(b.gridMode);
        boolean geo = "geometric".equals(b.gridMode);
        return inv ? invCoordinate(b.lower, b.upper, b.rows, price) : coordinate(b.lower, b.upper, b.rows, geo, price);
    }

    static double lvl(WidgetSnapshot.Bot b, boolean geo, boolean inv, int i) {
        return inv ? invLevel(b.lower, b.upper, b.rows, i) : level(b.lower, b.upper, b.rows, geo, i);
    }

    static double level(double lower, double upper, int rows, boolean geometric, int i) {
        if (geometric && lower > 0) return lower * Math.pow(upper / lower, (double) i / rows);
        return lower + i * (upper - lower) / rows;
    }

    /** Four digits, decimal point by size: 2.345 · .6543 · 12.76 · 1234 (same as fmt4 in the app). */
    static String fmt4(double n) {
        double a = Math.abs(n);
        String s;
        if (a >= 1000) s = String.valueOf(Math.round(a));
        else {
            int d = a >= 100 ? 1 : a >= 10 ? 2 : a >= 1 ? 3 : 4;
            s = String.format(Locale.US, "%." + d + "f", a);
        }
        if (s.startsWith("0.")) s = s.substring(1);
        return (n < 0 ? "−" : "") + s;
    }

    static String fmtPrice(double p, int precision) {
        // 10,000 and up (BTC): whole dollars, same as the app.
        int d = Math.abs(p) >= 10_000 ? 0 : Math.max(0, Math.min(8, precision));
        return String.format(Locale.US, "%." + d + "f", p);
    }

    static int mix(int a, int b, double t) {
        t = Math.max(0, Math.min(1, t));
        return Color.rgb(
            (int) (Color.red(a) + (Color.red(b) - Color.red(a)) * t),
            (int) (Color.green(a) + (Color.green(b) - Color.green(a)) * t),
            (int) (Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t));
    }

    public static Bitmap draw(WidgetSnapshot.Bot b, int widthPx, float density, boolean stale) {
        int w = widthPx;
        int h = (int) (widthPx * 0.6f);
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        float stroke = 7 * density;
        float r = Math.min(w / 2f - 30 * density, h - 26 * density);
        float cx = w / 2f;
        float cy = r + stroke + 4 * density;
        RectF oval = new RectF(cx - r, cy - r, cx + r, cy + r);

        Paint arc = new Paint(Paint.ANTI_ALIAS_FLAG);
        arc.setStyle(Paint.Style.STROKE);
        arc.setStrokeWidth(stroke);
        arc.setStrokeCap(Paint.Cap.ROUND);
        arc.setColor(TRACK);
        c.drawArc(oval, 180, 180, false, arc);

        Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
        text.setTypeface(Typeface.MONOSPACE);
        text.setTextAlign(Paint.Align.CENTER);

        if (b.lower == null || b.upper == null || b.rows <= 0 || b.price == null) {
            text.setColor(MUTED);
            text.setTextSize(12 * density);
            c.drawText(b.shortName == null ? "" : b.shortName, cx, cy - r * 0.3f, text);
            return bmp;
        }
        boolean geo = "geometric".equals(b.gridMode);
        boolean inv = "inverse".equals(b.gridMode);
        double coord = inv ? invCoordinate(b.lower, b.upper, b.rows, b.price) : coordinate(b.lower, b.upper, b.rows, geo, b.price);
        int centreLine = (int) Math.max(1, Math.min(Math.max(1, b.rows - 1), Math.round(coord)));
        int start = centreLine - 1;
        double ratio = Math.max(0, Math.min(1, (coord - start) / 2.0));
        double buy = lvl(b, geo, inv, start);
        double current = lvl(b, geo, inv, centreLine);
        double sell = lvl(b, geo, inv, start + 2);
        double lean = ratio * 2 - 1;
        int tint = lean < 0 ? mix(TEXT, DOWN, -lean) : mix(TEXT, UP, lean);
        float angle = (float) (180 + 180 * ratio);

        // Stretch pointer → nearer line: clear at the middle, fading in to vivid red (low) / green (high) at the ends.
        double t = Math.abs(lean);
        int band = t <= 0.7 ? (lean < 0 ? DOWN : UP) : mix(lean < 0 ? DOWN : UP, lean < 0 ? DOWN_VIVID : UP_VIVID, (t - 0.7) / 0.3);
        arc.setColor(band);
        arc.setAlpha((int) Math.round(230 * Math.min(1, t / 0.7)));
        if (ratio >= 0.5) c.drawArc(oval, angle, 360 - angle, false, arc);
        else c.drawArc(oval, 180, angle - 180, false, arc);

        // Pointer across the ring.
        double rad = Math.toRadians(angle);
        Paint ptr = new Paint(Paint.ANTI_ALIAS_FLAG);
        ptr.setColor(tint);
        ptr.setStrokeWidth(4 * density);
        ptr.setStrokeCap(Paint.Cap.ROUND);
        float rIn = r - stroke - 3 * density;
        float rOut = r + stroke * 0.6f;
        c.drawLine(cx + (float) (rIn * Math.cos(rad)), cy + (float) (rIn * Math.sin(rad)),
            cx + (float) (rOut * Math.cos(rad)), cy + (float) (rOut * Math.sin(rad)), ptr);

        // End labels: low/buy (left, red) and high/sell (right, green).
        text.setTextSize(10 * density);
        text.setColor(DOWN);
        c.drawText(fmtPrice(buy, b.precision), cx - r, cy + 14 * density, text);
        text.setColor(UP);
        c.drawText(fmtPrice(sell, b.precision), cx + r, cy + 14 * density, text);
        // Current grid line: a tick at the top, its price above it.
        Paint tick = new Paint(Paint.ANTI_ALIAS_FLAG);
        tick.setColor(MUTED);
        tick.setStrokeWidth(2 * density);
        c.drawLine(cx, cy - r - stroke / 2f, cx, cy - r + stroke, tick);

        // Centre: symbol, today's grid count, then distance to the nearer end line.
        boolean toSell = sell - b.price <= b.price - buy;
        double dist = Math.max(0, toSell ? sell - b.price : b.price - buy);
        text.setColor(MUTED);
        text.setTextSize(10 * density);
        c.drawText(b.shortName + ("paused".equals(b.status) ? " · PAUSED" : "") + " · " + fmtPrice(current, b.precision),
            cx, cy - r * 0.55f, text);
        text.setColor(TEXT);
        text.setTextSize(22 * density);
        text.setFakeBoldText(true);
        c.drawText(b.gridsToday == null ? "—" : String.valueOf(Math.round(b.gridsToday)), cx, cy - 12 * density, text);
        text.setFakeBoldText(false);
        text.setColor(MUTED);
        text.setTextSize(7 * density);
        c.drawText("GRIDS TODAY", cx, cy - 2 * density, text);
        text.setColor(tint);
        text.setTextSize(9 * density);
        c.drawText((toSell ? "↑ $" : "↓ $") + fmt4(dist) + (toSell ? " to sell" : " to buy"), cx, cy + 10 * density, text);
        if ("paused".equals(b.status)) {
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setColor(WARN);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(1.5f * density);
            c.drawArc(new RectF(cx - r + stroke, cy - r + stroke, cx + r - stroke, cy + r - stroke), 180, 180, false, p);
        }
        if (stale) {
            Paint dim = new Paint();
            dim.setColor(Color.argb(110, 11, 13, 18));
            c.drawRect(0, 0, w, h, dim);
        }
        return bmp;
    }

    /**
     * Horizontal daily low/high line gauge for the wider 4×2 widget, matching the app's green →
     * gray → red color ramp and glowing halo at the extremes (within 10% of low or high).
     */
    public static Bitmap drawDayRange(WidgetSnapshot.Bot b, int widthPx, float density, boolean stale) {
        int w = Math.max(100, widthPx);
        int h = (int) (26 * density);
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        if (b == null || b.dayLow == null || b.dayHigh == null || b.price == null) return bmp;
        Canvas c = new Canvas(bmp);
        double low = Math.min(b.dayLow, b.price);
        double high = Math.max(b.dayHigh, b.price);
        double span = high - low;
        double pct = span > 0 ? Math.max(0.0, Math.min(100.0, ((b.price - low) / span) * 100.0)) : 50.0;
        double d = (pct - 50.0) / 50.0;
        int color;
        if (Math.abs(d) < 0.02) {
            color = MUTED;
        } else {
            double x = Math.abs(d);
            int mid = d < 0 ? DOWN : UP;
            int vivid = d < 0 ? DOWN_VIVID : UP_VIVID;
            color = x <= 0.7 ? mix(MUTED, mid, x / 0.7) : mix(mid, vivid, (x - 0.7) / 0.3);
        }
        boolean extreme = pct <= 10.0 || pct >= 90.0;
        float pad = 4 * density;

        Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
        text.setTypeface(Typeface.MONOSPACE);
        text.setTextSize(9 * density);
        float labelY = 10 * density;

        text.setTextAlign(Paint.Align.LEFT);
        text.setColor(extreme && pct <= 50.0 ? color : MUTED);
        text.setFakeBoldText(extreme && pct <= 50.0);
        c.drawText("L " + fmtPrice(low, b.precision), pad, labelY, text);

        text.setTextAlign(Paint.Align.CENTER);
        text.setColor(MUTED);
        text.setFakeBoldText(false);
        c.drawText((b.shortName == null ? "" : b.shortName + " ") + "DAY RANGE", w / 2f, labelY, text);

        text.setTextAlign(Paint.Align.RIGHT);
        text.setColor(extreme && pct >= 50.0 ? color : MUTED);
        text.setFakeBoldText(extreme && pct >= 50.0);
        c.drawText("H " + fmtPrice(high, b.precision), w - pad, labelY, text);

        float barY = 19 * density;
        float barH = 5 * density;
        float barLeft = pad;
        float barRight = w - pad;
        float barW = barRight - barLeft;
        float r = barH / 2f;

        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(TRACK);
        c.drawRoundRect(new RectF(barLeft, barY - r, barRight, barY + r), r, r, p);

        // Extreme zone end tints (10% each side: red low left, green high right).
        float zoneW = barW * 0.10f;
        p.setColor(Color.argb(70, Color.red(DOWN), Color.green(DOWN), Color.blue(DOWN)));
        c.drawRoundRect(new RectF(barLeft, barY - r, barLeft + zoneW, barY + r), r, r, p);
        p.setColor(Color.argb(70, Color.red(UP), Color.green(UP), Color.blue(UP)));
        c.drawRoundRect(new RectF(barRight - zoneW, barY - r, barRight, barY + r), r, r, p);

        // Active fill from midpoint to current price.
        float midX = barLeft + barW * 0.5f;
        float curX = barLeft + barW * (float) (pct / 100.0);
        p.setColor(color);
        p.setAlpha(215);
        c.drawRoundRect(new RectF(Math.min(midX, curX), barY - r, Math.max(midX, curX), barY + r), r, r, p);

        // Glowing halo when at an extreme.
        if (extreme) {
            p.setColor(Color.argb(95, Color.red(color), Color.green(color), Color.blue(color)));
            c.drawCircle(curX, barY, 6.5f * density, p);
        }
        p.setColor(color);
        p.setAlpha(255);
        c.drawCircle(curX, barY, 4 * density, p);
        if (stale) {
            Paint dim = new Paint();
            dim.setColor(Color.argb(110, 11, 13, 18));
            c.drawRect(0, 0, w, h, dim);
        }
        return bmp;
    }
}
