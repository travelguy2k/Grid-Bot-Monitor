package app.gridwatch.monitor;

import java.io.IOException;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The ONLY native class able to POST to Pionex.
 * Allowlists strictly:
 *   GET  /api/v1/bot/orders/futuresGrid/order
 *   POST /api/v1/bot/orders/futuresGrid/resumeCheck  {buOrderId}
 *   POST /api/v1/bot/orders/futuresGrid/resume       {buOrderId, isResumeImmediate:true}
 * Any other method, path, extra field, or non-true isResumeImmediate throws before a request is built.
 */
public final class ResumeClient {

    public static final String BASE = "https://api.pionex.com";
    public static final String PATH_ORDER = "/api/v1/bot/orders/futuresGrid/order";
    public static final String PATH_RESUME_CHECK = "/api/v1/bot/orders/futuresGrid/resumeCheck";
    public static final String PATH_RESUME = "/api/v1/bot/orders/futuresGrid/resume";

    public static final class Reply {
        public final int status;
        public final String body;

        public Reply(int status, String body) {
            this.status = status;
            this.body = body == null ? "" : body;
        }
    }

    public interface Http {
        Reply send(String method, String url, Map<String, String> headers, String body) throws IOException;
    }

    public interface Clock {
        long now();
    }

    /** Thrown before any request is built when a method, path, or body violates the allowlist. */
    public static final class BlockedRequestException extends SecurityException {
        public final String method;
        public final String path;

        public BlockedRequestException(String method, String path, String detail) {
            super("Blocked by ResumeClient allowlist: " + method + " " + path
                + (detail == null || detail.isEmpty() ? "" : " (" + detail + ")"));
            this.method = method;
            this.path = path;
        }
    }

    /** Pionex API or HTTP error preserving both the error code and HTTP status. */
    public static final class ApiException extends IOException {
        public final String code;
        public final int httpStatus;

        public ApiException(String code, String message, int httpStatus) {
            super(message);
            this.code = code == null ? "UNKNOWN" : code;
            this.httpStatus = httpStatus;
        }

        public boolean isRetryable() {
            return "BOT_INTERNAL_ERROR".equals(code) || httpStatus >= 500;
        }

        public boolean isPermissionDenied() {
            return !isIpNotWhitelisted() && ("PERMISSION_DENIED".equals(code) || httpStatus == 403);
        }

        public boolean isAuthError() {
            return "NO_KEY".equals(code)
                || "APIKEY_LOST".equals(code)
                || "SIGNATURE_LOST".equals(code)
                || "INVALIE_APIKEY".equals(code)
                || "INVALID_APIKEY".equals(code)
                || "INVALID_SIGNATURE".equals(code)
                || "APIKEY_EXPIRED".equals(code);
        }

        public boolean isIpNotWhitelisted() {
            return "IP_NOT_WHITELISTED".equals(code);
        }

        /** True for real API key or permission errors (excludes transient IP_NOT_WHITELISTED). */
        public boolean isAuthOrPermissionError() {
            return isAuthError() || isPermissionDenied();
        }
    }

    public static final class CheckResult {
        public final boolean ok;
        public final String reason;

        public CheckResult(boolean ok, String reason) {
            this.ok = ok;
            this.reason = reason;
        }
    }

    private final String key;
    private final String secret;
    private final Http http;
    private final Clock clock;

    public ResumeClient(String key, String secret, Http http) {
        this(key, secret, http, System::currentTimeMillis);
    }

    public ResumeClient(String key, String secret, Http http, Clock clock) {
        this.key = key;
        this.secret = secret;
        this.http = http;
        this.clock = clock == null ? System::currentTimeMillis : clock;
    }

    // ------------------------------------------------------------------ allowlist

    /** Verifies method, path, and body fields before anything is serialized or signed. */
    public static void assertAllowed(String method, String path, JSONObject body) {
        if (method == null || path == null || path.contains("?") || path.contains("#") || path.contains("..")) {
            throw new BlockedRequestException(String.valueOf(method), String.valueOf(path), "invalid path");
        }
        if ("GET".equals(method)) {
            if (!PATH_ORDER.equals(path)) {
                throw new BlockedRequestException(method, path, "path not allowed");
            }
            if (body != null) {
                throw new BlockedRequestException(method, path, "GET cannot carry a body");
            }
            return;
        }
        if ("POST".equals(method)) {
            if (body == null) {
                throw new BlockedRequestException(method, path, "POST requires a body");
            }
            if (PATH_RESUME_CHECK.equals(path)) {
                checkExactKeys(method, path, body, false);
                requireBotId(method, path, body);
                return;
            }
            if (PATH_RESUME.equals(path)) {
                checkExactKeys(method, path, body, true);
                requireBotId(method, path, body);
                if (!Boolean.TRUE.equals(body.opt("isResumeImmediate"))) {
                    throw new BlockedRequestException(method, path, "isResumeImmediate must be strictly true");
                }
                return;
            }
            throw new BlockedRequestException(method, path, "path not allowed");
        }
        throw new BlockedRequestException(method, path, "method not allowed");
    }

    private static void checkExactKeys(String method, String path, JSONObject body, boolean requireImmediate) {
        Iterator<String> it = body.keys();
        boolean sawId = false;
        boolean sawImmediate = false;
        while (it.hasNext()) {
            String k = it.next();
            if ("buOrderId".equals(k)) {
                sawId = true;
            } else if (requireImmediate && "isResumeImmediate".equals(k)) {
                sawImmediate = true;
            } else {
                throw new BlockedRequestException(method, path, "field not allowed: " + k);
            }
        }
        if (!sawId) {
            throw new BlockedRequestException(method, path, "missing buOrderId");
        }
        if (requireImmediate && !sawImmediate) {
            throw new BlockedRequestException(method, path, "missing isResumeImmediate");
        }
    }

    private static void requireBotId(String method, String path, JSONObject body) {
        Object id = body.opt("buOrderId");
        if (!(id instanceof String) || ((String) id).isEmpty()) {
            throw new BlockedRequestException(method, path, "buOrderId must be a non-empty string");
        }
    }

    // ------------------------------------------------------------------ transport

    JSONObject send(String method, String path, Map<String, String> query, JSONObject body) throws IOException {
        assertAllowed(method, path, body);
        if (key == null || key.isEmpty() || secret == null || secret.isEmpty()) {
            throw new ApiException("NO_KEY", "Missing Pionex API credentials", 0);
        }

        Map<String, String> q = new HashMap<>();
        if (query != null) q.putAll(query);
        q.put("timestamp", String.valueOf(clock.now()));

        // Canonical compact JSON built from the validated allowlist fields so signed and sent bytes match.
        String bodyStr = null;
        if ("POST".equals(method)) {
            String id = (String) body.opt("buOrderId");
            if (PATH_RESUME_CHECK.equals(path)) {
                bodyStr = "{\"buOrderId\":" + JSONObject.quote(id) + "}";
            } else {
                bodyStr = "{\"buOrderId\":" + JSONObject.quote(id) + ",\"isResumeImmediate\":true}";
            }
        }

        String msg = PionexSigner.message(method, path, q, bodyStr);
        String sig = PionexSigner.hmacSha256Hex(secret, msg);
        String url = BASE + path + "?" + PionexSigner.canonicalQuery(q);

        Map<String, String> headers = new HashMap<>();
        headers.put("PIONEX-KEY", key);
        headers.put("PIONEX-SIGNATURE", sig);
        if (bodyStr != null) headers.put("Content-Type", "application/json");

        Reply reply = http.send(method, url, Collections.unmodifiableMap(headers), bodyStr);
        return parseEnvelope(reply.status, reply.body);
    }

    static JSONObject parseEnvelope(int status, String body) throws ApiException {
        JSONObject j;
        try {
            j = new JSONObject(body == null ? "" : body);
        } catch (JSONException e) {
            if (status == 429) throw new ApiException("RATE_LIMITED", "Too many requests", status);
            if (status == 451) {
                throw new ApiException("REGION_BLOCKED", "Pionex is not reachable from this network or region", status);
            }
            throw new ApiException("BAD_RESPONSE", "Unexpected response (HTTP " + status + ")", status);
        }
        boolean hasNonZeroCode = false;
        if (!j.has("result") && j.has("code") && !j.isNull("code")) {
            Object c = j.opt("code");
            if (c instanceof Number) {
                hasNonZeroCode = ((Number) c).intValue() != 0;
            } else {
                String cs = String.valueOf(c);
                hasNonZeroCode = !cs.isEmpty() && !"0".equals(cs);
            }
        }
        boolean failed = (j.has("result") && !j.optBoolean("result", true))
            || hasNonZeroCode
            || status >= 400;
        if (failed) {
            String code = ResumeRules.optStringOrNull(j, "reason");
            if (code == null || code.isEmpty()) code = ResumeRules.optStringOrNull(j, "code");
            if (code == null || code.isEmpty()) code = "HTTP_" + status;
            String message = ResumeRules.optStringOrNull(j, "message");
            if (message == null || message.isEmpty()) message = ResumeRules.optStringOrNull(j, "reason");
            if (message == null || message.isEmpty()) message = "Pionex refused the request";
            throw new ApiException(code, message, status);
        }
        JSONObject data = j.optJSONObject("data");
        return data == null ? new JSONObject() : data;
    }

    // ------------------------------------------------------------------ operations

    /** Reads a futures grid bot's current mapped status ("paused", "running", "resuming", "canceled", ...). */
    public String status(String botId) throws IOException {
        Map<String, String> q = new HashMap<>();
        q.put("buOrderId", botId);
        JSONObject r = send("GET", PATH_ORDER, q, null);
        JSONObject data = r.optJSONObject("buOrderData");
        String raw = data != null ? ResumeRules.optStringOrNull(data, "status") : null;
        if (raw == null || raw.isEmpty()) raw = ResumeRules.optStringOrNull(r, "status");
        return PionexReadClient.mapStatus(raw == null ? "" : raw);
    }

    /** Dry-run check before sending an immediate resume. */
    public CheckResult resumeCheck(String botId) throws IOException {
        JSONObject body = new JSONObject();
        try {
            body.put("buOrderId", botId);
        } catch (JSONException e) {
            throw new IllegalStateException("Failed to build resumeCheck body", e);
        }
        JSONObject d = send("POST", PATH_RESUME_CHECK, null, body);
        boolean ok = Boolean.TRUE.equals(d.opt("checkResult"));
        String reason = ResumeRules.optStringOrNull(d, "reason");
        if (reason != null && reason.isEmpty()) reason = null;
        return new CheckResult(ok, reason);
    }

    /** Sends an immediate resume for the given futures grid bot. */
    public void resume(String botId) throws IOException {
        JSONObject body = new JSONObject();
        try {
            body.put("buOrderId", botId);
            body.put("isResumeImmediate", true);
        } catch (JSONException e) {
            throw new IllegalStateException("Failed to build resume body", e);
        }
        send("POST", PATH_RESUME, null, body);
    }
}
