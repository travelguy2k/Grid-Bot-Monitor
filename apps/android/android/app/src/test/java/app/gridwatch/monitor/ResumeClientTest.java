package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Test;

/** Unit tests for ResumeClient allowlist, signing, body serialization, and error parsing. */
public class ResumeClientTest {

    private static final String KEY = "test-api-key";
    private static final String SECRET = "NFqv4MB3hB0SOiEsJNDP9e0jDdKPWbDqS_Z1dbU4";
    private static final long FIXED_TS = 1700000000000L;

    private static final class RecordedCall {
        final String method;
        final String url;
        final Map<String, String> headers;
        final String body;

        RecordedCall(String method, String url, Map<String, String> headers, String body) {
            this.method = method;
            this.url = url;
            this.headers = headers;
            this.body = body;
        }
    }

    private static final class FakeHttp implements ResumeClient.Http {
        final List<RecordedCall> calls = new ArrayList<>();
        ResumeClient.Reply nextReply = new ResumeClient.Reply(200, "{\"result\":true,\"data\":{}}");

        @Override
        public ResumeClient.Reply send(String method, String url, Map<String, String> headers, String body) {
            calls.add(new RecordedCall(method, url, headers, body));
            return nextReply;
        }
    }

    private static void assertBlocked(ResumeClient client, FakeHttp http, String method, String path, JSONObject body) {
        int before = http.calls.size();
        try {
            client.send(method, path, null, body);
            fail("Expected BlockedRequestException for " + method + " " + path + " body=" + body);
        } catch (ResumeClient.BlockedRequestException expected) {
            assertEquals("Http must never be called for blocked requests", before, http.calls.size());
        } catch (Exception other) {
            fail("Expected BlockedRequestException, got " + other);
        }
    }

    @Test
    public void refusesDisallowedPathsMethodsAndFieldsBeforeBuildingRequest() throws Exception {
        FakeHttp http = new FakeHttp();
        ResumeClient client = new ResumeClient(KEY, SECRET, http, () -> FIXED_TS);

        JSONObject idOnly = new JSONObject("{\"buOrderId\":\"b1\"}");
        JSONObject resumeBody = new JSONObject("{\"buOrderId\":\"b1\",\"isResumeImmediate\":true}");

        // Disallowed paths.
        assertBlocked(client, http, "POST", "/api/v1/bot/orders/futuresGrid/pause", idOnly);
        assertBlocked(client, http, "POST", "/api/v1/bot/orders/futuresGrid/pauseCheck", idOnly);
        assertBlocked(client, http, "POST", "/api/v1/bot/orders/futuresGrid/cancel", idOnly);
        assertBlocked(client, http, "POST", "/api/v1/trade/order", idOnly);
        assertBlocked(client, http, "GET", "/api/v1/bot/orders", null);
        assertBlocked(client, http, "GET", "/api/v1/bot/orders/spotGrid/order", null);

        // Disallowed methods and path smuggling.
        assertBlocked(client, http, "DELETE", ResumeClient.PATH_RESUME, resumeBody);
        assertBlocked(client, http, "PUT", ResumeClient.PATH_RESUME, resumeBody);
        assertBlocked(client, http, "GET", ResumeClient.PATH_ORDER, idOnly);
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME + "?extra=1", resumeBody);
        assertBlocked(client, http, "POST", "/api/v1/bot/orders/futuresGrid/../futuresGrid/resume", resumeBody);

        // resumeCheck body validation.
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME_CHECK, null);
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME_CHECK, new JSONObject("{}"));
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME_CHECK, new JSONObject("{\"buOrderId\":\"\"}"));
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME_CHECK,
            new JSONObject("{\"buOrderId\":\"b1\",\"isResumeImmediate\":true}"));

        // resume body validation: isResumeImmediate must be strictly boolean true and no extra fields.
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME, null);
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME, idOnly);
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME,
            new JSONObject("{\"buOrderId\":\"b1\",\"isResumeImmediate\":false}"));
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME,
            new JSONObject("{\"buOrderId\":\"b1\",\"isResumeImmediate\":\"true\"}"));
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME,
            new JSONObject("{\"buOrderId\":\"b1\",\"isResumeImmediate\":1}"));
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME,
            new JSONObject("{\"buOrderId\":\"b1\",\"isResumeImmediate\":true,\"triggerResumePriceUp\":\"2.5\"}"));
        assertBlocked(client, http, "POST", ResumeClient.PATH_RESUME,
            new JSONObject("{\"buOrderId\":\"\",\"isResumeImmediate\":true}"));

        assertEquals(0, http.calls.size());
    }

    @Test
    public void statusBuildsExactSignedGetRequestAndMapsStatus() throws Exception {
        FakeHttp http = new FakeHttp();
        http.nextReply = new ResumeClient.Reply(200,
            "{\"result\":true,\"data\":{\"buOrderData\":{\"status\":\"PRE_RESUME\"}}}");
        ResumeClient client = new ResumeClient(KEY, SECRET, http, () -> FIXED_TS);

        String st = client.status("bot-42");
        assertEquals("resuming", st);
        assertEquals(1, http.calls.size());

        RecordedCall call = http.calls.get(0);
        assertEquals("GET", call.method);
        assertEquals(
            "https://api.pionex.com/api/v1/bot/orders/futuresGrid/order?buOrderId=bot-42&timestamp=1700000000000",
            call.url);
        assertNull(call.body);
        assertEquals(KEY, call.headers.get("PIONEX-KEY"));
        assertNull(call.headers.get("Content-Type"));

        String expectedMsg = "GET/api/v1/bot/orders/futuresGrid/order?buOrderId=bot-42&timestamp=1700000000000";
        assertEquals(PionexSigner.hmacSha256Hex(SECRET, expectedMsg), call.headers.get("PIONEX-SIGNATURE"));
    }

    @Test
    public void resumeCheckSignsExactCompactBodyAndParsesResult() throws Exception {
        FakeHttp http = new FakeHttp();
        http.nextReply = new ResumeClient.Reply(200,
            "{\"result\":true,\"data\":{\"checkResult\":true}}");
        ResumeClient client = new ResumeClient(KEY, SECRET, http, () -> FIXED_TS);

        ResumeClient.CheckResult res = client.resumeCheck("bot-99");
        assertTrue(res.ok);
        assertNull(res.reason);
        assertEquals(1, http.calls.size());

        RecordedCall call = http.calls.get(0);
        assertEquals("POST", call.method);
        assertEquals(
            "https://api.pionex.com/api/v1/bot/orders/futuresGrid/resumeCheck?timestamp=1700000000000",
            call.url);
        assertEquals("{\"buOrderId\":\"bot-99\"}", call.body);
        assertEquals("application/json", call.headers.get("Content-Type"));
        assertEquals(KEY, call.headers.get("PIONEX-KEY"));

        String expectedMsg = "POST/api/v1/bot/orders/futuresGrid/resumeCheck?timestamp=1700000000000" + call.body;
        assertEquals(PionexSigner.hmacSha256Hex(SECRET, expectedMsg), call.headers.get("PIONEX-SIGNATURE"));
    }

    @Test
    public void resumeSignsExactCompactBodyWithImmediateTrue() throws Exception {
        FakeHttp http = new FakeHttp();
        http.nextReply = new ResumeClient.Reply(200, "{\"result\":true,\"data\":{}}");
        ResumeClient client = new ResumeClient(KEY, SECRET, http, () -> FIXED_TS);

        client.resume("bot-77");
        assertEquals(1, http.calls.size());

        RecordedCall call = http.calls.get(0);
        assertEquals("POST", call.method);
        assertEquals(
            "https://api.pionex.com/api/v1/bot/orders/futuresGrid/resume?timestamp=1700000000000",
            call.url);
        assertEquals("{\"buOrderId\":\"bot-77\",\"isResumeImmediate\":true}", call.body);
        assertEquals("application/json", call.headers.get("Content-Type"));
        assertEquals(KEY, call.headers.get("PIONEX-KEY"));

        String expectedMsg = "POST/api/v1/bot/orders/futuresGrid/resume?timestamp=1700000000000" + call.body;
        assertEquals(PionexSigner.hmacSha256Hex(SECRET, expectedMsg), call.headers.get("PIONEX-SIGNATURE"));
    }

    @Test
    public void errorsPreserveCodeAndHttpStatus() {
        FakeHttp http = new FakeHttp();
        ResumeClient client = new ResumeClient(KEY, SECRET, http, () -> FIXED_TS);

        // Business error in HTTP 200 envelope.
        http.nextReply = new ResumeClient.Reply(200,
            "{\"result\":false,\"reason\":\"BOT_INTERNAL_ERROR\",\"message\":\"Temporary error\"}");
        try {
            client.resume("b1");
            fail("Expected ApiException");
        } catch (ResumeClient.ApiException e) {
            assertEquals("BOT_INTERNAL_ERROR", e.code);
            assertEquals(200, e.httpStatus);
            assertTrue(e.isRetryable());
            assertFalse(e.isAuthOrPermissionError());
        } catch (Exception other) {
            fail("Unexpected exception: " + other);
        }

        // HTTP 502 with non-JSON gateway page.
        http.nextReply = new ResumeClient.Reply(502, "<html>Bad Gateway</html>");
        try {
            client.resume("b1");
            fail("Expected ApiException");
        } catch (ResumeClient.ApiException e) {
            assertEquals("BAD_RESPONSE", e.code);
            assertEquals(502, e.httpStatus);
            assertTrue(e.isRetryable());
        } catch (Exception other) {
            fail("Unexpected exception: " + other);
        }

        // Permission error in HTTP 403.
        http.nextReply = new ResumeClient.Reply(403,
            "{\"result\":false,\"code\":\"PERMISSION_DENIED\",\"message\":\"No bot control\"}");
        try {
            client.resume("b1");
            fail("Expected ApiException");
        } catch (ResumeClient.ApiException e) {
            assertEquals("PERMISSION_DENIED", e.code);
            assertEquals(403, e.httpStatus);
            assertFalse(e.isRetryable());
            assertTrue(e.isPermissionDenied());
            assertTrue(e.isAuthOrPermissionError());
        } catch (Exception other) {
            fail("Unexpected exception: " + other);
        }
    }

    @Test
    public void emptyCredentialsThrowNoKeyBeforeHttp() throws Exception {
        FakeHttp http = new FakeHttp();
        ResumeClient client = new ResumeClient("", "", http, () -> FIXED_TS);
        try {
            client.send("GET", ResumeClient.PATH_ORDER, Collections.singletonMap("buOrderId", "b1"), null);
            fail("Expected ApiException");
        } catch (ResumeClient.ApiException e) {
            assertEquals("NO_KEY", e.code);
            assertEquals(0, e.httpStatus);
            assertTrue(e.isAuthError());
            assertEquals(0, http.calls.size());
        }
    }

    @Test
    public void ipNotWhitelistedIsNotClassifiedAsAuthOrPermissionError() {
        ResumeClient.ApiException e200 =
            new ResumeClient.ApiException("IP_NOT_WHITELISTED", "IP not allowed", 200);
        assertTrue(e200.isIpNotWhitelisted());
        assertFalse(e200.isPermissionDenied());
        assertFalse(e200.isAuthOrPermissionError());

        ResumeClient.ApiException e403 =
            new ResumeClient.ApiException("IP_NOT_WHITELISTED", "IP not allowed", 403);
        assertTrue(e403.isIpNotWhitelisted());
        assertFalse(e403.isPermissionDenied());
        assertFalse(e403.isAuthOrPermissionError());
    }
}
