package app.gridwatch.monitor;

import java.util.Locale;

/** Grid maths and number formatting with no Android classes, so JVM unit tests can use it. */
final class GridMath {

    private GridMath() {}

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

    /** Grid coordinate of a price for this bot (0 = lower, rows = upper). */
    static double coord(WidgetSnapshot.Bot b, double price) {
        boolean inv = "inverse".equals(b.gridMode);
        boolean geo = "geometric".equals(b.gridMode);
        return inv ? invCoordinate(b.lower, b.upper, b.rows, price) : coordinate(b.lower, b.upper, b.rows, geo, price);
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
}
