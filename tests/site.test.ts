import { describe, expect, it } from "vitest";
import { formatUsd } from "../src/money.js";
import { parseAccepts, resolveAmount } from "../src/site.js";

const PAY_TO = "0x1111111111111111111111111111111111111111";

/** The shape the site documents for its 402. Kept verbatim so the parser is tested against docs. */
const documented402 = {
  code: "payment_required",
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      currency: "USDC",
      maxAmountRequired: "250000",
      payTo: PAY_TO,
      nonce: "nonce_abc123",
      expiresAt: "2026-12-10T19:30:00.000Z",
    },
  ],
};

describe("reading a 402", () => {
  it("parses the documented shape", () => {
    const [accept] = parseAccepts(documented402);
    expect(accept).toBeDefined();
    expect(accept!.network).toBe("eip155:8453");
    expect(accept!.currency).toBe("USDC");
    expect(accept!.payTo).toBe(PAY_TO);
    expect(accept!.nonce).toBe("nonce_abc123");
    expect(accept!.amountRaw).toBe("250000");
    expect(accept!.expiresAt).toBe(Date.parse("2026-12-10T19:30:00.000Z"));
  });

  it("parses a bare array and tolerates alternative field names", () => {
    const [accept] = parseAccepts([
      { network: "base", currency: "USDC", amount: "10000", payTo: PAY_TO, nonce: "n", expiresAt: 1_800_000_000 },
    ]);
    expect(accept!.amountRaw).toBe("10000");
    expect(accept!.expiresAt).toBe(1_800_000_000_000);
  });

  it("drops an offer with no address rather than paying an empty string", () => {
    expect(parseAccepts({ accepts: [{ amount: "1", nonce: "n", network: "eip155:8453" }] })).toEqual([]);
  });

  it("returns nothing for a body with no accepts, so the caller can refuse", () => {
    expect(parseAccepts({ error: "Unauthorized" })).toEqual([]);
    expect(parseAccepts(undefined)).toEqual([]);
  });
});

describe("reading the amount", () => {
  it("matches 6-decimal units against the public listing price", () => {
    const reading = resolveAmount("250000", "0.25");
    expect(formatUsd(reading.chosen)).toBe("0.25");
  });

  it("matches a decimal amount just as well", () => {
    expect(formatUsd(resolveAmount("0.25", "0.25").chosen)).toBe("0.25");
  });

  it("refuses when neither reading matches the price the listing advertises", () => {
    expect(() => resolveAmount("250000", "0.50")).toThrow(/no reading matches/);
  });

  it("refuses an ambiguous zero instead of paying zero", () => {
    expect(() => resolveAmount("0", "0.25")).toThrow(/no reading matches/);
  });

  it("names every reading it considered when it refuses", () => {
    try {
      resolveAmount("1999", "0.25");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toMatch(/read as 6-decimal units: 0\.001999 USD \(1999 units\)/);
      expect(message).toMatch(/read as decimal USD: 1999 USD \(1999000000 units\)/);
    }
  });
});
