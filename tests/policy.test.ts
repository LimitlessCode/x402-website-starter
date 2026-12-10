import { describe, expect, it } from "vitest";
import { parseUsd } from "../src/money.js";
import { checkPolicy, parsePolicy } from "../src/policy.js";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

function policy(overrides: Record<string, unknown> = {}) {
  return parsePolicy({
    network: "eip155:8453",
    asset: "USDC",
    per_payment_usd: "0.25",
    per_day_usd: "1.00",
    allowlist: [],
    deny_unlisted: false,
    ...overrides,
  });
}

const verify = (overrides: Record<string, unknown> = {}) => {
  try {
    policy(overrides);
    return "accepted";
  } catch (error) {
    return (error as Error).message;
  }
};

describe("policy parsing", () => {
  it("accepts the shipped example", () => {
    expect(policy().per_payment_usd).toBe(250_000n);
  });

  it("refuses a policy it does not understand instead of ignoring a line", () => {
    expect(verify({ daily_usd: "5.00" })).toMatch(/unknown key: daily_usd/);
  });

  it("refuses another chain", () => {
    expect(verify({ network: "base-sepolia" })).toMatch(/network must be eip155:8453/);
  });

  it("refuses another asset", () => {
    expect(verify({ asset: "USDT" })).toMatch(/asset must be USDC/);
  });

  it("refuses caps that contradict each other", () => {
    expect(verify({ per_payment_usd: "2.00", per_day_usd: "1.00" })).toMatch(/exceeds per_day_usd/);
  });

  it("refuses deny_unlisted with nothing listed", () => {
    expect(verify({ deny_unlisted: true })).toMatch(/allowlist is empty/);
  });

  it("refuses a payee list that is not addresses", () => {
    expect(verify({ allowlist: ["jarvis"] })).toMatch(/not an address/);
  });
});

describe("the spend gate", () => {
  const p = policy();
  const spend = (today: string) => ({ spentTodayUsd: parseUsd(today), spentToPayeeTodayUsd: 0n });

  it("allows a payment inside the caps", () => {
    expect(
      checkPolicy(p, { amountUsd: parseUsd("0.25"), payTo: PAY_TO, network: "eip155:8453", asset: "USDC" }, spend("0")),
    ).toEqual({ allow: true });
  });

  it("refuses one cent over the per-payment cap, and says so in dollars", () => {
    const verdict = checkPolicy(
      p,
      { amountUsd: parseUsd("0.26"), payTo: PAY_TO, network: "eip155:8453", asset: "USDC" },
      spend("0"),
    );
    expect(verdict.allow).toBe(false);
    expect(verdict.allow === false && verdict.reason).toMatch(/0\.26 exceeds the per-payment cap of 0\.25/);
  });

  it("counts what has already been spent today", () => {
    const verdict = checkPolicy(
      p,
      { amountUsd: parseUsd("0.25"), payTo: PAY_TO, network: "eip155:8453", asset: "USDC" },
      spend("0.90"),
    );
    expect(verdict.allow === false && verdict.reason).toMatch(/over the daily cap of 1/);
  });

  it("refuses a payee that is not on an enforcing allowlist", () => {
    const strict = policy({ deny_unlisted: true, allowlist: [PAY_TO] });
    const verdict = checkPolicy(
      strict,
      { amountUsd: parseUsd("0.01"), payTo: OTHER, network: "eip155:8453", asset: "USDC" },
      spend("0"),
    );
    expect(verdict.allow === false && verdict.reason).toMatch(/not on the allowlist/);
  });

  it("refuses another chain even when the amount is fine", () => {
    const verdict = checkPolicy(
      p,
      { amountUsd: parseUsd("0.01"), payTo: PAY_TO, network: "eip155:1", asset: "USDC" },
      spend("0"),
    );
    expect(verdict.allow === false && verdict.reason).toMatch(/only pays on eip155:8453/);
  });

  it("refuses a token address that is not USDC on Base", () => {
    const verdict = checkPolicy(
      p,
      {
        amountUsd: parseUsd("0.01"),
        payTo: PAY_TO,
        network: "eip155:8453",
        asset: "0xdac17f958d2ee523a2206206994597c13d831ec7",
      },
      spend("0"),
    );
    expect(verdict.allow === false && verdict.reason).toMatch(/only pays USDC/);
  });
});
