package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

/** Shared vectors from packages/core/test/vectors/signing-vectors.json. */
public class PionexSignerTest {
    private static final String SECRET = "NFqv4MB3hB0SOiEsJNDP9e0jDdKPWbDqS_Z1dbU4";

    private static Map<String, String> query() {
        Map<String, String> q = new HashMap<>();
        q.put("symbol", "BTC_USDT");
        q.put("limit", "1");
        q.put("timestamp", "1655896754515");
        return q;
    }

    @Test
    public void signsDocsExampleWithBody() {
        String body = "{\"symbol\": \"BTC_USDT\"}";
        String msg = PionexSigner.message("GET", "/api/v1/trade/allOrders", query(), body);
        assertEquals("GET/api/v1/trade/allOrders?limit=1&symbol=BTC_USDT&timestamp=1655896754515" + body, msg);
        assertEquals("ec83d21e1237cbe7e0172f79c0e3a4741c86f6b201ba762f21149bf195519be1",
                PionexSigner.hmacSha256Hex(SECRET, msg));
    }

    @Test
    public void signsWithoutBody() {
        String msg = PionexSigner.message("GET", "/api/v1/trade/allOrders", query(), null);
        assertEquals("GET/api/v1/trade/allOrders?limit=1&symbol=BTC_USDT&timestamp=1655896754515", msg);
        assertEquals("25dbbd2a6478ec4870653249d644cfb246eee4da347645cc98373f275e189242",
                PionexSigner.hmacSha256Hex(SECRET, msg));
    }
}
