package app.gridwatch.monitor;

import java.io.IOException;

/**
 * Executes a single bot resume with pre-check, dry-run, guarded retry, and status confirmation.
 * Never sends more than 2 resume POSTs, and never sends a second POST if bot status cannot be verified
 * as still paused.
 */
public final class ResumeExecutor {

    public static final int MAX_ATTEMPTS = 2;
    public static final long RETRY_DELAY_MS = 1_000L;
    public static final int PROBE_MAX_TRIES = 5;
    public static final long PROBE_INTERVAL_MS = 2_000L;
    public static final long CONFIRM_INTERVAL_MS = 1_500L;
    public static final long CONFIRM_TIMEOUT_MS = 30_000L;

    public interface Sleeper {
        void sleep(long ms) throws InterruptedException;
    }

    public enum Kind {
        RESUMED,
        ALREADY_RUNNING,
        NOT_PAUSED,
        NOT_SENT,
        FAILED,
        UNCONFIRMED
    }

    public static final class Outcome {
        public final Kind kind;
        public final String reason;
        public final String errorCode;
        public final int httpStatus;
        public final int attempts;

        public Outcome(Kind kind, String reason, String errorCode, int httpStatus, int attempts) {
            this.kind = kind;
            this.reason = reason;
            this.errorCode = errorCode;
            this.httpStatus = httpStatus;
            this.attempts = attempts;
        }

        public static Outcome resumed(int attempts) {
            return new Outcome(Kind.RESUMED, "Resumed", null, 0, attempts);
        }

        public static Outcome alreadyRunning(String reason) {
            return new Outcome(Kind.ALREADY_RUNNING, reason, null, 0, 0);
        }

        public static Outcome notPaused(String reason, int attempts) {
            return new Outcome(Kind.NOT_PAUSED, reason, null, 0, attempts);
        }

        public static Outcome notSent(String reason, String errorCode, int httpStatus) {
            return new Outcome(Kind.NOT_SENT, reason, errorCode, httpStatus, 0);
        }

        public static Outcome failed(String reason, String errorCode, int httpStatus, int attempts) {
            return new Outcome(Kind.FAILED, reason, errorCode, httpStatus, attempts);
        }

        public static Outcome unconfirmed(String reason, int attempts) {
            return new Outcome(Kind.UNCONFIRMED, reason, null, 0, attempts);
        }

        public boolean isAuthOrPermissionError() {
            if (errorCode == null && httpStatus == 0) return false;
            return new ResumeClient.ApiException(errorCode, "", httpStatus).isAuthOrPermissionError();
        }
    }

    private final ResumeClient client;
    private final Sleeper sleeper;
    private final ResumeClient.Clock clock;

    public ResumeExecutor(ResumeClient client) {
        this(client, Thread::sleep, System::currentTimeMillis);
    }

    public ResumeExecutor(ResumeClient client, Sleeper sleeper, ResumeClient.Clock clock) {
        this.client = client;
        this.sleeper = sleeper == null ? Thread::sleep : sleeper;
        this.clock = clock == null ? System::currentTimeMillis : clock;
    }

    public Outcome execute(String botId) {
        String initial;
        try {
            initial = client.status(botId);
        } catch (ResumeClient.ApiException e) {
            if (isPreSendTransientError(e)) {
                return Outcome.notSent(e.getMessage(), e.code, e.httpStatus);
            }
            return Outcome.failed(e.getMessage(), e.code, e.httpStatus, 0);
        } catch (IOException e) {
            return Outcome.notSent(networkMessage(e), "NETWORK", 0);
        }

        if ("running".equals(initial) || "resuming".equals(initial)) {
            return Outcome.alreadyRunning("Bot is already " + initial);
        }
        if ("canceled".equals(initial)) {
            return Outcome.notPaused("Bot is not paused (" + initial + ")", 0);
        }
        if (!"paused".equals(initial)) {
            String label = isUnreadableStatus(initial) ? "unknown" : initial;
            return Outcome.notSent("Bot status is " + label + "; resume not sent", null, 0);
        }

        int attempt = 0;
        int resumePosts = 0;
        while (attempt < MAX_ATTEMPTS) {
            attempt++;

            // Dry-run check before sending the resume POST.
            ResumeClient.CheckResult check;
            try {
                check = client.resumeCheck(botId);
            } catch (ResumeClient.ApiException e) {
                if (resumePosts > 0) {
                    return resolveAfterResumePost(
                        botId,
                        resumePosts,
                        e.getMessage(),
                        e.code,
                        e.httpStatus,
                        "Could not verify bot status after resumeCheck error. Check the bot in Pionex.");
                }
                if (e.isRetryable() && attempt < MAX_ATTEMPTS) {
                    if (!sleepQuietly(RETRY_DELAY_MS)) {
                        return Outcome.notSent("Interrupted while retrying resumeCheck", "INTERRUPTED", 0);
                    }
                    String probed = probeStatus(botId);
                    if (isUnreadableStatus(probed)) {
                        return Outcome.notSent(e.getMessage(), e.code, e.httpStatus);
                    }
                    if ("running".equals(probed) || "resuming".equals(probed)) {
                        return Outcome.alreadyRunning("Bot is already " + probed);
                    }
                    if ("canceled".equals(probed)) {
                        return Outcome.notPaused("Bot is no longer paused (" + probed + ")", 0);
                    }
                    if (!"paused".equals(probed)) {
                        return Outcome.notSent("Bot status is " + probed + "; resume not sent", null, 0);
                    }
                    continue;
                }
                if (isPreSendTransientError(e)) {
                    return Outcome.notSent(e.getMessage(), e.code, e.httpStatus);
                }
                return Outcome.failed(e.getMessage(), e.code, e.httpStatus, 0);
            } catch (IOException e) {
                if (resumePosts > 0) {
                    return resolveAfterResumePost(
                        botId,
                        resumePosts,
                        networkMessage(e),
                        "NETWORK",
                        0,
                        "Could not verify bot status after resumeCheck connection error. Check the bot in Pionex.");
                }
                return Outcome.notSent(networkMessage(e), "NETWORK", 0);
            }

            if (!check.ok) {
                String why = check.reason != null && !check.reason.isEmpty()
                    ? check.reason
                    : "Pionex says this bot cannot be resumed right now";
                if (resumePosts > 0) {
                    return resolveAfterResumePost(
                        botId,
                        resumePosts,
                        why,
                        null,
                        0,
                        "Could not verify bot status after resumeCheck refusal. Check the bot in Pionex.");
                }
                return Outcome.failed(why, null, 0, 0);
            }

            // Send the immediate resume POST.
            resumePosts++;
            try {
                client.resume(botId);
                return confirm(botId, resumePosts);
            } catch (ResumeClient.ApiException e) {
                boolean ambiguous = !e.isAuthOrPermissionError()
                    && (e.isRetryable() || "BAD_RESPONSE".equals(e.code));
                if (!ambiguous) {
                    return Outcome.failed(e.getMessage(), e.code, e.httpStatus, resumePosts);
                }
                boolean canRetry = e.isRetryable() && attempt < MAX_ATTEMPTS;
                if (canRetry && !sleepQuietly(RETRY_DELAY_MS)) {
                    return Outcome.unconfirmed("Interrupted while retrying resume. Check the bot in Pionex.", resumePosts);
                }
                String probed = probeStatus(botId);
                if (isUnreadableStatus(probed)) {
                    return Outcome.unconfirmed(
                        "Could not verify bot status after resume error. Check the bot in Pionex.",
                        resumePosts);
                }
                if ("running".equals(probed)) return Outcome.resumed(resumePosts);
                if ("resuming".equals(probed)) return confirm(botId, resumePosts);
                if ("paused".equals(probed)) {
                    if (canRetry) {
                        // Still paused with an attempt remaining: loop uses the remaining attempt.
                        continue;
                    }
                    return Outcome.failed(e.getMessage(), e.code, e.httpStatus, resumePosts);
                }
                return Outcome.notPaused("Bot is no longer paused (" + probed + ")", resumePosts);
            } catch (IOException e) {
                // No reply after sending resume: re-read status before ever considering another POST or failing.
                String probed = probeStatus(botId);
                if (isUnreadableStatus(probed)) {
                    return Outcome.unconfirmed(
                        "Could not verify bot status after connection error. Check the bot in Pionex.",
                        resumePosts);
                }
                if ("running".equals(probed)) return Outcome.resumed(resumePosts);
                if ("resuming".equals(probed)) return confirm(botId, resumePosts);
                if ("paused".equals(probed)) {
                    if (attempt < MAX_ATTEMPTS) {
                        // Still paused with an attempt remaining: loop proceeds to the final attempt.
                        continue;
                    }
                    return Outcome.failed(networkMessage(e), "NETWORK", 0, resumePosts);
                }
                return Outcome.notPaused("Bot is no longer paused (" + probed + ")", resumePosts);
            }
        }
        return Outcome.failed("Resume failed after " + MAX_ATTEMPTS + " attempts", null, 0, resumePosts);
    }

    /**
     * Re-reads bot status after a resume POST has already been sent, so we never report FAILED
     * when the POST actually took effect or when status cannot be verified.
     */
    private Outcome resolveAfterResumePost(
            String botId,
            int resumePosts,
            String failureReason,
            String errorCode,
            int httpStatus,
            String unconfirmedMessage) {
        String probed = probeStatus(botId);
        if (isUnreadableStatus(probed)) {
            return Outcome.unconfirmed(unconfirmedMessage, resumePosts);
        }
        if ("running".equals(probed)) return Outcome.resumed(resumePosts);
        if ("resuming".equals(probed)) return confirm(botId, resumePosts);
        if ("paused".equals(probed)) {
            return Outcome.failed(failureReason, errorCode, httpStatus, resumePosts);
        }
        return Outcome.notPaused("Bot is no longer paused (" + probed + ")", resumePosts);
    }

    private static boolean isPreSendTransientError(ResumeClient.ApiException e) {
        // Switching networks (e.g. Wi-Fi to mobile) can temporarily trigger IP_NOT_WHITELISTED.
        if (e.isIpNotWhitelisted()) return true;
        if (e.isAuthOrPermissionError()) return false;
        return e.isRetryable()
            || e.httpStatus == 429
            || "RATE_LIMITED".equals(e.code)
            || "BAD_RESPONSE".equals(e.code);
    }

    private static boolean isUnreadableStatus(String status) {
        return status == null || status.isEmpty() || "unknown".equals(status);
    }

    /** Re-reads bot status up to PROBE_MAX_TRIES times, PROBE_INTERVAL_MS apart. Returns null if unreadable. */
    private String probeStatus(String botId) {
        for (int i = 0; i < PROBE_MAX_TRIES; i++) {
            try {
                return client.status(botId);
            } catch (IOException ignored) {
                if (i + 1 < PROBE_MAX_TRIES && !sleepQuietly(PROBE_INTERVAL_MS)) {
                    return null;
                }
            }
        }
        return null;
    }

    /** Polls status every CONFIRM_INTERVAL_MS for up to CONFIRM_TIMEOUT_MS until the bot reports running. */
    private Outcome confirm(String botId, int attempts) {
        long start = clock.now();
        while (true) {
            try {
                String st = client.status(botId);
                if ("running".equals(st)) return Outcome.resumed(attempts);
            } catch (IOException ignored) {
                // Keep polling until the confirmation timeout expires.
            }
            if (clock.now() - start >= CONFIRM_TIMEOUT_MS) {
                return Outcome.unconfirmed(
                    "Pionex accepted the resume but has not confirmed it yet. Check the bot in Pionex.",
                    attempts);
            }
            if (!sleepQuietly(CONFIRM_INTERVAL_MS)) {
                return Outcome.unconfirmed("Interrupted while confirming resume. Check the bot in Pionex.", attempts);
            }
        }
    }

    private boolean sleepQuietly(long ms) {
        try {
            sleeper.sleep(ms);
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private static String networkMessage(IOException e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? "Could not reach Pionex" : "Could not reach Pionex: " + m;
    }
}
