package app.gridwatch.monitor;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Pionex request signing, ported from packages/core/src/pionex/signing.ts.
 * Must pass the shared vectors in packages/core/test/vectors/signing-vectors.json (see PionexSignerTest).
 */
public final class PionexSigner {

    private PionexSigner() {}

    // Values are signed unencoded; only allow characters that never need URL encoding so the signed
    // bytes and the sent bytes are always the same.
    private static final Pattern SAFE = Pattern.compile("^[A-Za-z0-9_.-]*$");

    /** Sorted {@code k=v&k=v} in ASCII key order, dropping null values. */
    public static String canonicalQuery(Map<String, String> query) {
        TreeMap<String, String> sorted = new TreeMap<>();
        for (Map.Entry<String, String> e : query.entrySet()) {
            if (e.getValue() == null) continue;
            if (!SAFE.matcher(e.getKey()).matches() || !SAFE.matcher(e.getValue()).matches()) {
                throw new IllegalArgumentException("Query parameter " + e.getKey() + " would need URL encoding");
            }
            sorted.put(e.getKey(), e.getValue());
        }
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : sorted.entrySet()) {
            if (sb.length() > 0) sb.append('&');
            sb.append(e.getKey()).append('=').append(e.getValue());
        }
        return sb.toString();
    }

    /** {@code {METHOD}{PATH}?{SORTED_QUERY}{BODY}} exactly as Pionex hashes it. */
    public static String message(String method, String path, Map<String, String> query, String body) {
        return method + path + "?" + canonicalQuery(query) + (body == null ? "" : body);
    }

    public static String hmacSha256Hex(String secret, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] out = mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(out.length * 2);
            for (byte b : out) hex.append(String.format("%02x", b & 0xff));
            return hex.toString();
        } catch (Exception e) {
            throw new IllegalStateException("HMAC-SHA256 unavailable", e);
        }
    }
}
