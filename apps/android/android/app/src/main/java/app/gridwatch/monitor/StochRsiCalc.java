package app.gridwatch.monitor;

/**
 * Stoch RSI %K and %D, the same maths as packages/core/src/indicators (TradingView's ta.rma,
 * ta.rsi, ta.stoch and ta.sma). NaN stands for "not enough data yet" (null in the TypeScript version).
 */
public final class StochRsiCalc {

    private StochRsiCalc() {}

    static double[] sma(double[] src, int length) {
        double[] out = new double[src.length];
        for (int i = 0; i < src.length; i++) {
            out[i] = Double.NaN;
            if (i + 1 < length) continue;
            double sum = 0;
            boolean ok = true;
            for (int j = i - length + 1; j <= i; j++) {
                if (Double.isNaN(src[j])) {
                    ok = false;
                    break;
                }
                sum += src[j];
            }
            if (ok) out[i] = sum / length;
        }
        return out;
    }

    static double[] rma(double[] src, int length) {
        double[] out = new double[src.length];
        double alpha = 1.0 / length;
        double prev = Double.NaN;
        double seedSum = 0;
        int seedN = 0;
        for (int i = 0; i < src.length; i++) {
            double v = src[i];
            if (Double.isNaN(v)) {
                out[i] = prev;
                continue;
            }
            if (Double.isNaN(prev)) {
                seedSum += v;
                seedN++;
                if (seedN == length) {
                    prev = seedSum / length;
                    seedSum = 0;
                    seedN = 0;
                }
                out[i] = prev;
                continue;
            }
            prev = alpha * v + (1 - alpha) * prev;
            out[i] = prev;
        }
        return out;
    }

    static double[] rsi(double[] closes, int length) {
        int n = closes.length;
        double[] gains = new double[n];
        double[] losses = new double[n];
        if (n > 0) {
            gains[0] = Double.NaN;
            losses[0] = Double.NaN;
        }
        for (int i = 1; i < n; i++) {
            double ch = closes[i] - closes[i - 1];
            gains[i] = Math.max(ch, 0);
            losses[i] = Math.max(-ch, 0);
        }
        double[] up = rma(gains, length);
        double[] down = rma(losses, length);
        double[] out = new double[n];
        for (int i = 0; i < n; i++) {
            double u = up[i];
            double d = down[i];
            if (Double.isNaN(u) || Double.isNaN(d)) out[i] = Double.NaN;
            else if (d == 0) out[i] = 100;
            else if (u == 0) out[i] = 0;
            else out[i] = 100 - 100 / (1 + u / d);
        }
        return out;
    }

    static double[] stoch(double[] src, int length) {
        double[] out = new double[src.length];
        for (int i = 0; i < src.length; i++) {
            out[i] = Double.NaN;
            if (i + 1 < length) continue;
            double hi = Double.NEGATIVE_INFINITY;
            double lo = Double.POSITIVE_INFINITY;
            boolean ok = true;
            for (int j = i - length + 1; j <= i; j++) {
                if (Double.isNaN(src[j])) {
                    ok = false;
                    break;
                }
                hi = Math.max(hi, src[j]);
                lo = Math.min(lo, src[j]);
            }
            double v = src[i];
            if (ok && !Double.isNaN(v) && hi != lo) out[i] = 100 * (v - lo) / (hi - lo);
        }
        return out;
    }

    /** %K series aligned with the closes. */
    public static double[] kSeries(double[] closes, int rsiLength, int stochLength, int kSmoothing) {
        return sma(stoch(rsi(closes, rsiLength), stochLength), kSmoothing);
    }

    /** %D series (SMA of %K) aligned with the %K series. */
    public static double[] dSeries(double[] kSeries, int dSmoothing) {
        return sma(kSeries, dSmoothing);
    }

    /** Both %K (index 0) and %D (index 1) series aligned with the closes. */
    public static double[][] kdSeries(double[] closes, int rsiLength, int stochLength, int kSmoothing, int dSmoothing) {
        double[] k = kSeries(closes, rsiLength, stochLength, kSmoothing);
        double[] d = sma(k, dSmoothing);
        return new double[][] {k, d};
    }

    /** Latest %K, or NaN while warming up. */
    public static double lastK(double[] closes, int rsiLength, int stochLength, int kSmoothing) {
        double[] k = kSeries(closes, rsiLength, stochLength, kSmoothing);
        return k.length == 0 ? Double.NaN : k[k.length - 1];
    }

    /** Latest {%K, %D}, with NaN while warming up. */
    public static double[] lastKd(double[] closes, int rsiLength, int stochLength, int kSmoothing, int dSmoothing) {
        double[][] kd = kdSeries(closes, rsiLength, stochLength, kSmoothing, dSmoothing);
        int n = kd[0].length;
        return n == 0 ? new double[] {Double.NaN, Double.NaN} : new double[] {kd[0][n - 1], kd[1][n - 1]};
    }
}
