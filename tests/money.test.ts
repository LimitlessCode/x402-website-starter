import { describe, expect, it } from "vitest";
import { formatUsd, parseUsd } from "../src/money.js";

describe("USDC amounts", () => {
  it("parses the prices sellers actually post", () => {
    expect(parseUsd("0.25")).toBe(250_000n);
    expect(parseUsd("0.01")).toBe(10_000n);
    expect(parseUsd("9")).toBe(9_000_000n);
    expect(parseUsd("0.000001")).toBe(1n);
  });

  it("refuses to round a price", () => {
    expect(() => parseUsd("0.1234567")).toThrow(/more than 6 decimals/);
  });

  it("refuses anything that is not a plain decimal", () => {
    for (const bad of ["", "-1", "1e6", "0x10", "1,000", "abc", "0.2.1"]) {
      expect(() => parseUsd(bad), bad).toThrow();
    }
  });

  it("trims surrounding whitespace rather than rejecting a copied price", () => {
    expect(parseUsd(" 0.2 ")).toBe(200_000n);
  });

  it("round-trips without trailing zeros", () => {
    for (const s of ["0.25", "1", "0.010001", "9", "0.000001"]) {
      expect(formatUsd(parseUsd(s))).toBe(s);
    }
  });
});
