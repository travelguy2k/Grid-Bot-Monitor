package app.gridwatch.monitor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class WidgetSnapshotTest {

    @Test
    public void convertsCoinMarginedProfitToUsdAndSumsWithUsdtBots() {
        WidgetSnapshot snap = new WidgetSnapshot();

        WidgetSnapshot.Bot usdtBot = new WidgetSnapshot.Bot();
        usdtBot.id = "usdt-1";
        usdtBot.symbol = "BTC_USDT_PERP";
        usdtBot.price = 90000.0;
        usdtBot.todayProfit = 12.50;
        usdtBot.coinMargined = false;
        usdtBot.dayLow = 88500.0;
        usdtBot.dayHigh = 91200.0;

        WidgetSnapshot.Bot coinBot = new WidgetSnapshot.Bot();
        coinBot.id = "cm-1";
        coinBot.symbol = "XRP_USDT_PERP";
        coinBot.price = 2.50;
        coinBot.todayProfit = 10.0; // 10 XRP = $25.00
        coinBot.coinMargined = true;

        snap.bots.add(usdtBot);
        snap.bots.add(coinBot);

        WidgetSnapshot roundTrip = WidgetSnapshot.parse(snap.toJson());
        assertEquals(2, roundTrip.bots.size());
        assertTrue(roundTrip.bots.get(1).coinMargined);
        assertEquals(88500.0, roundTrip.bots.get(0).dayLow, 1e-6);
        assertEquals(91200.0, roundTrip.bots.get(0).dayHigh, 1e-6);
        assertNull(roundTrip.bots.get(1).dayLow);
        assertEquals(12.50, roundTrip.bots.get(0).todayProfitUsd(), 1e-6);
        assertEquals(25.00, roundTrip.bots.get(1).todayProfitUsd(), 1e-6);
        assertEquals(37.50, roundTrip.todayGridProfit(), 1e-6);
    }

    @Test
    public void coinMarginedWithoutPriceDoesNotReportRawCoinsAsUsd() {
        WidgetSnapshot.Bot coinBot = new WidgetSnapshot.Bot();
        coinBot.id = "cm-no-price";
        coinBot.todayProfit = 10.0;
        coinBot.price = null;
        coinBot.coinMargined = true;

        assertNull(coinBot.todayProfitUsd());
    }
}
