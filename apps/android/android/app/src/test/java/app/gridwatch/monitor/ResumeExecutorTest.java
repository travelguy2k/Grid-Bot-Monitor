package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import org.junit.Test;

/** Unit tests for ResumeExecutor state machine using fake Http and fake Clock. */
public class ResumeExecutorTest {

    private static final String KEY = "test-key";
    private static final String SECRET = "test-secret";

    private static final class FakeClock implements ResumeClient.Clock, ResumeExecutor.Sleeper {
        long now = 1_000_000L;
        final List<Long> sleeps = new ArrayList<>();

        @Override
        public long now() {
            return now;
        }

        @Override
        public void sleep(long ms) {
            sleeps.add(ms);
            now += ms;
        }
    }

    private interface Responder {
        ResumeClient.Reply respond() throws IOException;
    }

    private static final class ScriptedHttp implements ResumeClient.Http {
        final Deque<Responder> statusReplies = new ArrayDeque<>();
        final Deque<Responder> checkReplies = new ArrayDeque<>();
        final Deque<Responder> resumeReplies = new ArrayDeque<>();
        int statusCalls;
        int checkCalls;
        int resumeCalls;
        Responder defaultStatus;

        void queueStatus(String status) {
            statusReplies.add(() -> new ResumeClient.Reply(200,
                "{\"result\":true,\"data\":{\"buOrderData\":{\"status\":\"" + status + "\"}}}"));
        }

        void queueStatusReply(int status, String body) {
            statusReplies.add(() -> new ResumeClient.Reply(status, body));
        }

        void queueStatusError(IOException e) {
            statusReplies.add(() -> {
                throw e;
            });
        }

        void queueCheckOk() {
            checkReplies.add(() -> new ResumeClient.Reply(200,
                "{\"result\":true,\"data\":{\"checkResult\":true}}"));
        }

        void queueCheckRefused(String reason) {
            checkReplies.add(() -> new ResumeClient.Reply(200,
                "{\"result\":true,\"data\":{\"checkResult\":false,\"reason\":\"" + reason + "\"}}"));
        }

        void queueCheckReply(int status, String body) {
            checkReplies.add(() -> new ResumeClient.Reply(status, body));
        }

        void queueCheckError(IOException e) {
            checkReplies.add(() -> {
                throw e;
            });
        }

        void queueResumeOk() {
            resumeReplies.add(() -> new ResumeClient.Reply(200, "{\"result\":true,\"data\":{}}"));
        }

        void queueResumeReply(int status, String body) {
            resumeReplies.add(() -> new ResumeClient.Reply(status, body));
        }

        void queueResumeError(IOException e) {
            resumeReplies.add(() -> {
                throw e;
            });
        }

        @Override
        public ResumeClient.Reply send(String method, String url, Map<String, String> headers, String body)
                throws IOException {
            if (url.contains(ResumeClient.PATH_ORDER)) {
                statusCalls++;
                Responder r = statusReplies.poll();
                if (r == null) r = defaultStatus;
                if (r == null) throw new AssertionError("Unexpected status call #" + statusCalls);
                return r.respond();
            }
            if (url.contains(ResumeClient.PATH_RESUME_CHECK)) {
                checkCalls++;
                Responder r = checkReplies.poll();
                if (r == null) throw new AssertionError("Unexpected resumeCheck call #" + checkCalls);
                return r.respond();
            }
            if (url.contains(ResumeClient.PATH_RESUME)) {
                resumeCalls++;
                Responder r = resumeReplies.poll();
                if (r == null) throw new AssertionError("Unexpected resume call #" + resumeCalls);
                return r.respond();
            }
            throw new AssertionError("Unexpected URL: " + url);
        }
    }

    private static ResumeExecutor executor(ScriptedHttp http, FakeClock clock) {
        ResumeClient client = new ResumeClient(KEY, SECRET, http, clock);
        return new ResumeExecutor(client, clock, clock);
    }

    @Test
    public void successAfterConfirmationPoll() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeOk();
        http.queueStatus("resuming");
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out.kind);
        assertEquals(1, http.resumeCalls);
        assertEquals(1, http.checkCalls);
        assertEquals(1, clock.sleeps.size());
        assertEquals(Long.valueOf(ResumeExecutor.CONFIRM_INTERVAL_MS), clock.sleeps.get(0));
    }

    @Test
    public void refusalFromResumeCheckNeverPostsResume() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckRefused("Insufficient margin");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out.kind);
        assertEquals("Insufficient margin", out.reason);
        assertEquals(1, http.checkCalls);
        assertEquals(0, http.resumeCalls);
    }

    @Test
    public void retriesOnceOn5xxAndSucceeds() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeReply(502, "<html>Bad Gateway</html>");
        // Probe before retry sees still paused.
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeOk();
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out.kind);
        assertEquals(2, http.resumeCalls);
        assertEquals(2, http.checkCalls);
        assertEquals(Long.valueOf(ResumeExecutor.RETRY_DELAY_MS), clock.sleeps.get(0));
    }

    @Test
    public void retriesOnceOnBotInternalErrorAndSucceeds() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeReply(200,
            "{\"result\":false,\"reason\":\"BOT_INTERNAL_ERROR\",\"message\":\"Internal error\"}");
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeOk();
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out.kind);
        assertEquals(2, http.resumeCalls);
    }

    @Test
    public void timeoutWhereBotIsInFactRunningSendsExactlyOneResumePost() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeError(new SocketTimeoutException("read timed out"));
        // Probe sees it is already running.
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out.kind);
        assertEquals(1, http.resumeCalls);
        assertEquals(1, http.checkCalls);
    }

    @Test
    public void timeoutWhereBotIsResumingConfirmsWithoutSecondPost() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeError(new SocketTimeoutException("read timed out"));
        http.queueStatus("resuming");
        http.queueStatus("resuming");
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out.kind);
        assertEquals(1, http.resumeCalls);
    }

    @Test
    public void timeoutAndStillPausedUsesRemainingAttempt() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeError(new SocketTimeoutException("read timed out"));
        // Probe fails once then sees paused.
        http.queueStatusError(new IOException("temporary"));
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeOk();
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out.kind);
        assertEquals(2, http.resumeCalls);
        assertEquals(Long.valueOf(ResumeExecutor.PROBE_INTERVAL_MS), clock.sleeps.get(0));
    }

    @Test
    public void unreadableStatusAfterTimeoutReturnsUnconfirmedAndNeverSendsSecondPost() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeError(new SocketTimeoutException("read timed out"));
        for (int i = 0; i < ResumeExecutor.PROBE_MAX_TRIES; i++) {
            http.queueStatusError(new IOException("offline"));
        }

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.UNCONFIRMED, out.kind);
        assertEquals(1, http.resumeCalls);
        assertEquals(1 + ResumeExecutor.PROBE_MAX_TRIES, http.statusCalls);
        assertEquals(ResumeExecutor.PROBE_MAX_TRIES - 1, clock.sleeps.size());
    }

    @Test
    public void neverMoreThanTwoResumePostsOnRepeated5xx() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err 1\"}");
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err 2\"}");
        // Final attempt also re-reads status before reporting FAILED.
        http.queueStatus("paused");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out.kind);
        assertEquals(2, http.resumeCalls);
        assertEquals(3, http.statusCalls);
        assertEquals(500, out.httpStatus);
    }

    @Test
    public void neverMoreThanTwoResumePostsOnRepeatedTimeouts() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeError(new SocketTimeoutException("timeout 1"));
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeError(new SocketTimeoutException("timeout 2"));
        http.queueStatus("paused");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out.kind);
        assertEquals(2, http.resumeCalls);
    }

    @Test
    public void botAlreadyRunningSendsNoPost() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("running");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.ALREADY_RUNNING, out.kind);
        assertEquals(0, http.checkCalls);
        assertEquals(0, http.resumeCalls);
    }

    @Test
    public void botCanceledReturnsNotPausedWithNoPost() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("canceled");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_PAUSED, out.kind);
        assertEquals(0, http.checkCalls);
        assertEquals(0, http.resumeCalls);
    }

    @Test
    public void nonRetryableAuthErrorFailsImmediately() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeReply(403,
            "{\"result\":false,\"code\":\"PERMISSION_DENIED\",\"message\":\"No bot control\"}");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out.kind);
        assertEquals(1, http.resumeCalls);
        assertEquals("PERMISSION_DENIED", out.errorCode);
        assertEquals(403, out.httpStatus);
        assertTrue(out.isAuthOrPermissionError());
    }

    @Test
    public void confirmTimeoutReturnsUnconfirmedAfter30Seconds() {
        ScriptedHttp http = new ScriptedHttp();
        FakeClock clock = new FakeClock();
        http.queueStatus("paused");
        http.queueCheckOk();
        http.queueResumeOk();
        http.defaultStatus = () -> new ResumeClient.Reply(200,
            "{\"result\":true,\"data\":{\"buOrderData\":{\"status\":\"resuming\"}}}");

        ResumeExecutor.Outcome out = executor(http, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.UNCONFIRMED, out.kind);
        assertEquals(1, http.resumeCalls);
        assertEquals(ResumeExecutor.CONFIRM_TIMEOUT_MS, clock.now - 1_000_000L);
    }

    @Test
    public void lastAttempt5xxReReadsStatusForRunningResumingAndUnreadable() {
        // Running on last-attempt probe => RESUMED.
        ScriptedHttp http1 = new ScriptedHttp();
        FakeClock clock1 = new FakeClock();
        http1.queueStatus("paused");
        http1.queueCheckOk();
        http1.queueResumeReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err 1\"}");
        http1.queueStatus("paused");
        http1.queueCheckOk();
        http1.queueResumeReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err 2\"}");
        http1.queueStatus("running");

        ResumeExecutor.Outcome out1 = executor(http1, clock1).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out1.kind);
        assertEquals(2, http1.resumeCalls);

        // Resuming on last-attempt probe => confirms until running.
        ScriptedHttp http2 = new ScriptedHttp();
        FakeClock clock2 = new FakeClock();
        http2.queueStatus("paused");
        http2.queueCheckOk();
        http2.queueResumeReply(200, "{\"result\":false,\"reason\":\"BOT_INTERNAL_ERROR\",\"message\":\"err 1\"}");
        http2.queueStatus("paused");
        http2.queueCheckOk();
        http2.queueResumeReply(200, "{\"result\":false,\"reason\":\"BOT_INTERNAL_ERROR\",\"message\":\"err 2\"}");
        http2.queueStatus("resuming");
        http2.queueStatus("running");

        ResumeExecutor.Outcome out2 = executor(http2, clock2).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out2.kind);
        assertEquals(2, http2.resumeCalls);

        // Unreadable on last-attempt probe => UNCONFIRMED.
        ScriptedHttp http3 = new ScriptedHttp();
        FakeClock clock3 = new FakeClock();
        http3.queueStatus("paused");
        http3.queueCheckOk();
        http3.queueResumeReply(502, "<html>Bad Gateway</html>");
        http3.queueStatus("paused");
        http3.queueCheckOk();
        http3.queueResumeReply(502, "<html>Bad Gateway</html>");
        for (int i = 0; i < ResumeExecutor.PROBE_MAX_TRIES; i++) {
            http3.queueStatusError(new IOException("offline"));
        }

        ResumeExecutor.Outcome out3 = executor(http3, clock3).execute("b1");
        assertEquals(ResumeExecutor.Kind.UNCONFIRMED, out3.kind);
        assertEquals(2, http3.resumeCalls);
    }

    @Test
    public void lastAttemptTimeoutReReadsStatusForRunningAndUnreadable() {
        ScriptedHttp http1 = new ScriptedHttp();
        FakeClock clock1 = new FakeClock();
        http1.queueStatus("paused");
        http1.queueCheckOk();
        http1.queueResumeError(new SocketTimeoutException("t1"));
        http1.queueStatus("paused");
        http1.queueCheckOk();
        http1.queueResumeError(new SocketTimeoutException("t2"));
        http1.queueStatus("running");

        ResumeExecutor.Outcome out1 = executor(http1, clock1).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out1.kind);
        assertEquals(2, http1.resumeCalls);

        ScriptedHttp http2 = new ScriptedHttp();
        FakeClock clock2 = new FakeClock();
        http2.queueStatus("paused");
        http2.queueCheckOk();
        http2.queueResumeError(new SocketTimeoutException("t1"));
        http2.queueStatus("paused");
        http2.queueCheckOk();
        http2.queueResumeError(new SocketTimeoutException("t2"));
        for (int i = 0; i < ResumeExecutor.PROBE_MAX_TRIES; i++) {
            http2.queueStatusError(new IOException("offline"));
        }

        ResumeExecutor.Outcome out2 = executor(http2, clock2).execute("b1");
        assertEquals(ResumeExecutor.Kind.UNCONFIRMED, out2.kind);
        assertEquals(2, http2.resumeCalls);
    }

    @Test
    public void badResponseAfterResumeReReadsStatusBeforeFailing() {
        // 200 non-JSON where bot actually resumed => RESUMED (no second POST).
        ScriptedHttp http1 = new ScriptedHttp();
        FakeClock clock1 = new FakeClock();
        http1.queueStatus("paused");
        http1.queueCheckOk();
        http1.queueResumeReply(200, "<html>truncated</html>");
        http1.queueStatus("running");

        ResumeExecutor.Outcome out1 = executor(http1, clock1).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out1.kind);
        assertEquals(1, http1.resumeCalls);

        // 200 non-JSON where bot is resuming => confirms until running.
        ScriptedHttp http2 = new ScriptedHttp();
        FakeClock clock2 = new FakeClock();
        http2.queueStatus("paused");
        http2.queueCheckOk();
        http2.queueResumeReply(200, "not-json");
        http2.queueStatus("resuming");
        http2.queueStatus("running");

        ResumeExecutor.Outcome out2 = executor(http2, clock2).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out2.kind);
        assertEquals(1, http2.resumeCalls);

        // 200 non-JSON where bot is still paused => FAILED.
        ScriptedHttp http3 = new ScriptedHttp();
        FakeClock clock3 = new FakeClock();
        http3.queueStatus("paused");
        http3.queueCheckOk();
        http3.queueResumeReply(200, "not-json");
        http3.queueStatus("paused");

        ResumeExecutor.Outcome out3 = executor(http3, clock3).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out3.kind);
        assertEquals("BAD_RESPONSE", out3.errorCode);
        assertEquals(1, http3.resumeCalls);

        // 200 non-JSON where status is unreadable => UNCONFIRMED.
        ScriptedHttp http4 = new ScriptedHttp();
        FakeClock clock4 = new FakeClock();
        http4.queueStatus("paused");
        http4.queueCheckOk();
        http4.queueResumeReply(200, "not-json");
        for (int i = 0; i < ResumeExecutor.PROBE_MAX_TRIES; i++) {
            http4.queueStatusError(new IOException("offline"));
        }

        ResumeExecutor.Outcome out4 = executor(http4, clock4).execute("b1");
        assertEquals(ResumeExecutor.Kind.UNCONFIRMED, out4.kind);
        assertEquals(1, http4.resumeCalls);
    }

    @Test
    public void attempt2ResumeCheckRefusalOrErrorAfterPostReReadsStatus() {
        // Attempt 1 posted, attempt 2 resumeCheck refused because bot is now running => RESUMED.
        ScriptedHttp http1 = new ScriptedHttp();
        FakeClock clock1 = new FakeClock();
        http1.queueStatus("paused");
        http1.queueCheckOk();
        http1.queueResumeReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err\"}");
        http1.queueStatus("paused");
        http1.queueCheckRefused("Bot is not paused");
        http1.queueStatus("running");

        ResumeExecutor.Outcome out1 = executor(http1, clock1).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out1.kind);
        assertEquals(1, http1.resumeCalls);

        // Attempt 2 resumeCheck refused and bot is resuming => confirm => RESUMED.
        ScriptedHttp http2 = new ScriptedHttp();
        FakeClock clock2 = new FakeClock();
        http2.queueStatus("paused");
        http2.queueCheckOk();
        http2.queueResumeError(new SocketTimeoutException("timeout"));
        http2.queueStatus("paused");
        http2.queueCheckRefused("Bot is resuming");
        http2.queueStatus("resuming");
        http2.queueStatus("running");

        ResumeExecutor.Outcome out2 = executor(http2, clock2).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out2.kind);
        assertEquals(1, http2.resumeCalls);

        // Attempt 2 resumeCheck refused and bot is still paused => FAILED.
        ScriptedHttp http3 = new ScriptedHttp();
        FakeClock clock3 = new FakeClock();
        http3.queueStatus("paused");
        http3.queueCheckOk();
        http3.queueResumeError(new SocketTimeoutException("timeout"));
        http3.queueStatus("paused");
        http3.queueCheckRefused("Margin too low");
        http3.queueStatus("paused");

        ResumeExecutor.Outcome out3 = executor(http3, clock3).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out3.kind);
        assertEquals("Margin too low", out3.reason);
        assertEquals(1, http3.resumeCalls);

        // Attempt 2 resumeCheck IOException and probe sees running => RESUMED.
        ScriptedHttp http4 = new ScriptedHttp();
        FakeClock clock4 = new FakeClock();
        http4.queueStatus("paused");
        http4.queueCheckOk();
        http4.queueResumeError(new SocketTimeoutException("timeout"));
        http4.queueStatus("paused");
        http4.queueCheckError(new SocketTimeoutException("check timeout"));
        http4.queueStatus("running");

        ResumeExecutor.Outcome out4 = executor(http4, clock4).execute("b1");
        assertEquals(ResumeExecutor.Kind.RESUMED, out4.kind);
        assertEquals(1, http4.resumeCalls);

        // Attempt 2 resumeCheck API error and probe returns unknown => UNCONFIRMED.
        ScriptedHttp http5 = new ScriptedHttp();
        FakeClock clock5 = new FakeClock();
        http5.queueStatus("paused");
        http5.queueCheckOk();
        http5.queueResumeReply(502, "<html>502</html>");
        http5.queueStatus("paused");
        http5.queueCheckReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err\"}");
        http5.queueStatus("mystery_state");

        ResumeExecutor.Outcome out5 = executor(http5, clock5).execute("b1");
        assertEquals(ResumeExecutor.Kind.UNCONFIRMED, out5.kind);
        assertEquals(1, http5.resumeCalls);
    }

    @Test
    public void preSendNetworkRetryableAndUnknownStatusReturnNotSent() {
        // Network error on initial status.
        ScriptedHttp http1 = new ScriptedHttp();
        http1.queueStatusError(new SocketTimeoutException("no network"));
        ResumeExecutor.Outcome out1 = executor(http1, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out1.kind);
        assertEquals(0, http1.resumeCalls);

        // HTTP 503 on initial status.
        ScriptedHttp http2 = new ScriptedHttp();
        http2.queueStatusReply(503, "<html>unavailable</html>");
        ResumeExecutor.Outcome out2 = executor(http2, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out2.kind);
        assertEquals(503, out2.httpStatus);
        assertEquals(0, http2.resumeCalls);

        // HTTP 429 on initial status.
        ScriptedHttp http3 = new ScriptedHttp();
        http3.queueStatusReply(429, "Too Many Requests");
        ResumeExecutor.Outcome out3 = executor(http3, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out3.kind);
        assertEquals(429, out3.httpStatus);
        assertEquals(0, http3.resumeCalls);

        // BOT_INTERNAL_ERROR on initial status.
        ScriptedHttp http4 = new ScriptedHttp();
        http4.queueStatusReply(200,
            "{\"result\":false,\"reason\":\"BOT_INTERNAL_ERROR\",\"message\":\"busy\"}");
        ResumeExecutor.Outcome out4 = executor(http4, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out4.kind);
        assertEquals("BOT_INTERNAL_ERROR", out4.errorCode);
        assertEquals(0, http4.resumeCalls);

        // Unreadable (BAD_RESPONSE) on initial status.
        ScriptedHttp http5 = new ScriptedHttp();
        http5.queueStatusReply(200, "not json");
        ResumeExecutor.Outcome out5 = executor(http5, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out5.kind);
        assertEquals("BAD_RESPONSE", out5.errorCode);
        assertEquals(0, http5.resumeCalls);

        // Unknown mapped status on initial status.
        ScriptedHttp http6 = new ScriptedHttp();
        http6.queueStatus("weird_new_status");
        ResumeExecutor.Outcome out6 = executor(http6, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out6.kind);
        assertEquals(0, http6.resumeCalls);
    }

    @Test
    public void transitionalInitialStatusesReturnNotSent() {
        String[] transitional = {"pausing", "pre_pause", "prepare", "adjust_params", "destroy_grid"};
        for (String st : transitional) {
            ScriptedHttp http = new ScriptedHttp();
            http.queueStatus(st);
            ResumeExecutor.Outcome out = executor(http, new FakeClock()).execute("b1");
            assertEquals("Expected NOT_SENT for " + st, ResumeExecutor.Kind.NOT_SENT, out.kind);
            assertEquals(0, http.checkCalls);
            assertEquals(0, http.resumeCalls);
        }
    }

    @Test
    public void preSendResumeCheckTransientErrorsReturnNotSent() {
        // IOException on resumeCheck before any resume POST.
        ScriptedHttp http1 = new ScriptedHttp();
        http1.queueStatus("paused");
        http1.queueCheckError(new SocketTimeoutException("timeout"));
        ResumeExecutor.Outcome out1 = executor(http1, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out1.kind);
        assertEquals(0, http1.resumeCalls);

        // 429 on resumeCheck before any resume POST.
        ScriptedHttp http2 = new ScriptedHttp();
        http2.queueStatus("paused");
        http2.queueCheckReply(429, "{\"result\":false,\"code\":\"RATE_LIMITED\",\"message\":\"slow down\"}");
        ResumeExecutor.Outcome out2 = executor(http2, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out2.kind);
        assertEquals(429, out2.httpStatus);
        assertEquals(0, http2.resumeCalls);

        // Repeated 500 on resumeCheck before any resume POST.
        ScriptedHttp http3 = new ScriptedHttp();
        http3.queueStatus("paused");
        http3.queueCheckReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err 1\"}");
        http3.queueStatus("paused");
        http3.queueCheckReply(500, "{\"result\":false,\"code\":\"HTTP_500\",\"message\":\"err 2\"}");
        ResumeExecutor.Outcome out3 = executor(http3, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out3.kind);
        assertEquals(0, http3.resumeCalls);

        // BAD_RESPONSE on resumeCheck before any resume POST.
        ScriptedHttp http4 = new ScriptedHttp();
        http4.queueStatus("paused");
        http4.queueCheckReply(200, "<html>proxy error</html>");
        ResumeExecutor.Outcome out4 = executor(http4, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out4.kind);
        assertEquals(0, http4.resumeCalls);

        // Retryable resumeCheck error where probe sees bot is pausing => NOT_SENT.
        ScriptedHttp http5 = new ScriptedHttp();
        http5.queueStatus("paused");
        http5.queueCheckReply(502, "<html>502</html>");
        http5.queueStatus("pausing");
        ResumeExecutor.Outcome out5 = executor(http5, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out5.kind);
        assertEquals(0, http5.resumeCalls);
    }

    @Test
    public void preSendAuthAndPermissionErrorsStayFailed() {
        ScriptedHttp http1 = new ScriptedHttp();
        http1.queueStatusReply(403,
            "{\"result\":false,\"code\":\"PERMISSION_DENIED\",\"message\":\"No bot control\"}");
        ResumeExecutor.Outcome out1 = executor(http1, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out1.kind);
        assertTrue(out1.isAuthOrPermissionError());
        assertEquals(0, http1.resumeCalls);

        ScriptedHttp http2 = new ScriptedHttp();
        http2.queueStatus("paused");
        http2.queueCheckReply(200,
            "{\"result\":false,\"reason\":\"INVALID_APIKEY\",\"message\":\"Bad key\"}");
        ResumeExecutor.Outcome out2 = executor(http2, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out2.kind);
        assertTrue(out2.isAuthOrPermissionError());
        assertEquals(0, http2.resumeCalls);

        // Missing credentials stay FAILED.
        FakeClock clock = new FakeClock();
        ResumeClient noKeyClient = new ResumeClient("", "", new ScriptedHttp(), clock);
        ResumeExecutor.Outcome out3 = new ResumeExecutor(noKeyClient, clock, clock).execute("b1");
        assertEquals(ResumeExecutor.Kind.FAILED, out3.kind);
        assertEquals("NO_KEY", out3.errorCode);
        assertTrue(out3.isAuthOrPermissionError());
    }

    @Test
    public void ipNotWhitelistedBeforePostReturnsNotSent() {
        // IP_NOT_WHITELISTED (HTTP 200) on initial status => NOT_SENT, no POSTs.
        ScriptedHttp http1 = new ScriptedHttp();
        http1.queueStatusReply(200,
            "{\"result\":false,\"code\":\"IP_NOT_WHITELISTED\",\"message\":\"IP not allowed\"}");
        ResumeExecutor.Outcome out1 = executor(http1, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out1.kind);
        assertEquals("IP_NOT_WHITELISTED", out1.errorCode);
        assertEquals(0, http1.checkCalls);
        assertEquals(0, http1.resumeCalls);

        // IP_NOT_WHITELISTED (HTTP 403) on initial status => NOT_SENT (not misclassified as PERMISSION_DENIED).
        ScriptedHttp http2 = new ScriptedHttp();
        http2.queueStatusReply(403,
            "{\"result\":false,\"code\":\"IP_NOT_WHITELISTED\",\"message\":\"IP not allowed\"}");
        ResumeExecutor.Outcome out2 = executor(http2, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out2.kind);
        assertEquals("IP_NOT_WHITELISTED", out2.errorCode);
        assertEquals(403, out2.httpStatus);
        assertEquals(0, http2.checkCalls);
        assertEquals(0, http2.resumeCalls);

        // IP_NOT_WHITELISTED on resumeCheck before any resume POST => NOT_SENT.
        ScriptedHttp http3 = new ScriptedHttp();
        http3.queueStatus("paused");
        http3.queueCheckReply(200,
            "{\"result\":false,\"code\":\"IP_NOT_WHITELISTED\",\"message\":\"IP not allowed\"}");
        ResumeExecutor.Outcome out3 = executor(http3, new FakeClock()).execute("b1");
        assertEquals(ResumeExecutor.Kind.NOT_SENT, out3.kind);
        assertEquals("IP_NOT_WHITELISTED", out3.errorCode);
        assertEquals(1, http3.checkCalls);
        assertEquals(0, http3.resumeCalls);
    }
}
