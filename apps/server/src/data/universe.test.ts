import { describe, expect, it } from "vitest";
import { ALL_SERIES, findInstrument, FX_EURUSD, toEngineInstrument, UNIVERSE } from "./universe.ts";

describe("universe", () => {
  it("holds the 25 instruments of the plan: 10 Paris stocks, 10 US stocks, 5 crypto pairs", () => {
    const count = (assetClass: string) => UNIVERSE.filter((instrument) => instrument.assetClass === assetClass).length;

    expect(UNIVERSE).toHaveLength(25);
    expect([count("stock_fr"), count("stock_us"), count("crypto")]).toEqual([10, 10, 5]);
    expect(new Set(UNIVERSE.map((instrument) => instrument.id)).size).toBe(25);
  });

  it("quotes Paris stocks in EUR on Yahoo and everything else in USD, crypto on Binance", () => {
    for (const instrument of UNIVERSE) {
      const expected =
        instrument.assetClass === "stock_fr"
          ? { quoteCcy: "EUR", provider: "yahoo", exchangeTz: "Europe/Paris" }
          : instrument.assetClass === "stock_us"
            ? { quoteCcy: "USD", provider: "yahoo", exchangeTz: "America/New_York" }
            : { quoteCcy: "USD", provider: "binance", exchangeTz: "UTC" };
      expect(instrument).toMatchObject(expected);
    }
    expect(UNIVERSE.filter((instrument) => instrument.assetClass === "stock_fr").every((instrument) => instrument.id.endsWith(".PA"))).toBe(true);
  });

  it("keeps EUR/USD out of the tradable instruments", () => {
    expect(ALL_SERIES).toHaveLength(26);
    expect(findInstrument(FX_EURUSD.id)).toBeUndefined();
    expect(findInstrument("MC.PA")?.name).toBe("LVMH");
  });

  it("gives the engine an instrument without provider details", () => {
    const instrument = findInstrument("BTCUSDT");

    expect(instrument && toEngineInstrument(instrument)).toStrictEqual({
      id: "BTCUSDT",
      name: "Bitcoin",
      assetClass: "crypto",
      quoteCcy: "USD",
    });
  });
});
