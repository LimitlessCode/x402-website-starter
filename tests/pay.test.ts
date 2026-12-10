import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buyListing } from "../src/pay.js";
import type { Config } from "../src/config.js";

const SITE = "https://x402.website";
const LISTING_ID = "lst_test";
const PAY_TO = "0x1111111111111111111111111111111111111111";
const PRIVATE_KEY = `0x${"11".repeat(32)}` as const;
const PAYER = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";

let dir: string;
let config: Config;
let ledgerPath: string;
let sent: Array<{ to: string; amount: bigint }>;
let sequence: string[];
let proofStatus: number;
let expiresInMs: number;
let listingPrice: string;
let amountRaw: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "x402shop-pay-"));
  ledgerPath = join(dir, "ledger.jsonl");
  const policyPath = join(dir, "policy.json");
  writeFileSync(
    policyPath,
    JSON.stringify({
      network: "eip155:8453",
      asset: "USDC",
      per_payment_usd: "0.25",
      per_day_usd: "1.00",
      allowlist: [],
      deny_unlisted: false,
    }),
  );
  config = {
    site: SITE,
    agentKey: "x402_live_test",
    privateKey: PRIVATE_KEY,
    rpcUrl: "http://127.0.0.1:1",
    policyPath,
    ledgerPath,
  };
  sent = [];
  sequence = [];
  proofStatus = 201;
  expiresInMs = 30 * 60_000;
  listingPrice = "0.25";
  amountRaw = "250000";

  const json = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/v2/market/listing/")) {
        return json(
          {
            status: "success",
            listing: { id: LISTING_ID, handle: "shop", title: "Quote", priceUsd: listingPrice, kind: "service", active: true },
          },
          200,
        );
      }
      if (url.includes("/api/v1/agent/market/purchase")) {
        const headers = new Headers(init?.headers);
        if (headers.get("x402-payment") === null) {
          sequence.push("challenge");
          return json(
            {
              code: "payment_required",
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:8453",
                  currency: "USDC",
                  maxAmountRequired: amountRaw,
                  payTo: PAY_TO,
                  nonce: "nonce_1",
                  expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
                },
              ],
            },
            402,
          );
        }
        sequence.push("proof");
        if (proofStatus !== 201) return json({ code: "payment_required", accepts: [] }, proofStatus);
        return json({ status: "success", order: { id: "ord_1" }, deliverable: { verdict: "SAFE", score: 92 } }, 201);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const send = async ({ to, amount }: { to: string; amount: bigint }) => {
  sent.push({ to, amount });
  // The invariant under test: the intent row is already on disk before the transaction is broadcast.
  expect(readFileSync(ledgerPath, "utf8")).toMatch(/"state":"intent"/);
  sequence.push("send");
  return `0x${"ab".repeat(32)}` as const;
};
const waitForReceipt = async () => {
  sequence.push("receipt");
  return { status: "success" as const };
};

describe("buying a listing", () => {
  it("quotes without spending when confirmed is false", async () => {
    const report = await buyListing({ config, listingId: LISTING_ID, confirm: false, send, waitForReceipt });
    expect(report.dryRun).toBe(true);
    expect(report.sent).toBe(false);
    expect(report.amountUsd).toBe("0.25");
    expect(sent).toEqual([]);
    expect(sequence).toEqual(["challenge"]);
  });

  it("records the intent before sending, then the hash, then the proof", async () => {
    const report = await buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt });
    expect(sent).toEqual([{ to: PAY_TO, amount: 250_000n }]);
    expect(sequence).toEqual(["challenge", "send", "receipt", "proof"]);

    const rows = readFileSync(ledgerPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { state: string; nonce: string; txHash?: string });
    expect(rows.map((r) => r.state)).toEqual(["intent", "sent", "confirmed", "proved"]);
    expect(rows.every((r) => r.nonce === "nonce_1")).toBe(true);
    expect(rows[3]!.txHash).toBe(`0x${"ab".repeat(32)}`);

    expect(report.delivered).toBe(true);
    expect(report.deliverable).toEqual({ verdict: "SAFE", score: 92 });
    expect(report.policy).toEqual({ allow: true });
  });

  it("refuses a price over the per-payment cap and sends nothing", async () => {
    listingPrice = "2.00";
    amountRaw = "2000000";
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt })).rejects.toThrow(
      /refused by policy: 2 exceeds the per-payment cap of 0\.25/,
    );
    expect(sent).toEqual([]);
  });

  it("refuses to pay when the 402 asks for a different chain", async () => {
    const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/api/v2/market/listing/")) {
          return json(
            { status: "success", listing: { id: LISTING_ID, handle: "shop", title: "Quote", priceUsd: listingPrice, kind: "service", active: true } },
            200,
          );
        }
        return json(
          {
            code: "payment_required",
            accepts: [
              { scheme: "exact", network: "solana:5eykt", currency: "USDC", maxAmountRequired: "250000", payTo: PAY_TO, nonce: "n" },
            ],
          },
          402,
        );
      }),
    );
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt })).rejects.toThrow(
      /pays USDC on Base \(eip155:8453\) only/,
    );
    expect(sent).toEqual([]);
  });

  it("does not retry when the seller rejects the payment that was already sent", async () => {
    proofStatus = 402;
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt })).rejects.toThrow(
      /money has left the wallet/,
    );
    const rows = readFileSync(ledgerPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { state: string });
    expect(rows.map((r) => r.state)).toEqual(["intent", "sent", "confirmed", "failed"]);
    expect(sent).toHaveLength(1);
  });

  it("refuses a second payment for a nonce that already has a transaction", async () => {
    await buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt });
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt })).rejects.toThrow(
      /already has a transaction recorded/,
    );
    expect(sent).toHaveLength(1);
  });

  it("records a failure when the send throws before broadcast, so a rerun is allowed", async () => {
    const failing = async () => {
      throw new Error("insufficient funds for gas");
    };
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send: failing, waitForReceipt })).rejects.toThrow(
      /insufficient funds/,
    );
    const rows = readFileSync(ledgerPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { state: string; txHash?: string });
    expect(rows.map((r) => r.state)).toEqual(["intent", "failed"]);
    expect(rows[1]!.txHash).toBeUndefined();
    const ledgerRow = rows[0] as { payer?: string };
    expect(ledgerRow.payer?.toLowerCase()).toBe(PAYER.toLowerCase());
  });

  it("retries successfully after a send that never reached the chain", async () => {
    let attempts = 0;
    const flaky = async ({ to, amount }: { to: string; amount: bigint }) => {
      attempts += 1;
      if (attempts === 1) throw new Error("nonce too low: the node never accepted it");
      sent.push({ to, amount });
      return `0x${"cd".repeat(32)}` as const;
    };
    await expect(
      buyListing({ config, listingId: LISTING_ID, confirm: true, send: flaky, waitForReceipt }),
    ).rejects.toThrow(/never accepted it/);
    const second = await buyListing({ config, listingId: LISTING_ID, confirm: true, send: flaky, waitForReceipt });
    expect(second.delivered).toBe(true);
    expect(sent).toHaveLength(1);
    const rows = readFileSync(ledgerPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { state: string });
    expect(rows.map((r) => r.state)).toEqual(["intent", "failed", "intent", "sent", "confirmed", "proved"]);
  });

  it("abandons terms that would expire before the proof can land", async () => {
    expiresInMs = 5_000;
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt })).rejects.toThrow(
      /expire in 5s/,
    );
    expect(sent).toEqual([]);
  });

  it("pays the USDC offer when a challenge lists several tokens on Base", async () => {
    const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/v2/market/listing/")) {
          return json(
            { status: "success", listing: { id: LISTING_ID, handle: "shop", title: "Quote", priceUsd: listingPrice, kind: "service", active: true } },
            200,
          );
        }
        const headers = new Headers(init?.headers);
        if (headers.get("x402-payment") !== null) return json({ status: "success", deliverable: { ok: true } }, 201);
        return json(
          {
            code: "payment_required",
            accepts: [
              { scheme: "exact", network: "eip155:8453", currency: "USDT", maxAmountRequired: "250000", payTo: "0x2222222222222222222222222222222222222222", nonce: "n" },
              { scheme: "exact", network: "eip155:8453", currency: "USDC", maxAmountRequired: "250000", payTo: PAY_TO, nonce: "n" },
            ],
          },
          402,
        );
      }),
    );
    const report = await buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt });
    expect(report.payTo).toBe(PAY_TO);
    expect(sent).toEqual([{ to: PAY_TO, amount: 250_000n }]);
  });

  it("refuses when the only offer on Base is not USDC", async () => {
    const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        if (String(input).includes("/api/v2/market/listing/")) {
          return json(
            { status: "success", listing: { id: LISTING_ID, handle: "shop", title: "Quote", priceUsd: listingPrice, kind: "service", active: true } },
            200,
          );
        }
        return json(
          {
            code: "payment_required",
            accepts: [
              { scheme: "exact", network: "eip155:8453", currency: "USDT", maxAmountRequired: "250000", payTo: PAY_TO, nonce: "n" },
            ],
          },
          402,
        );
      }),
    );
    await expect(buyListing({ config, listingId: LISTING_ID, confirm: true, send, waitForReceipt })).rejects.toThrow(
      /pays USDC/,
    );
    expect(sent).toEqual([]);
  });

  it("refuses when the wallet has no key at all", async () => {
    await expect(
      buyListing({ config: { ...config, privateKey: undefined }, listingId: LISTING_ID, confirm: true, send, waitForReceipt }),
    ).rejects.toThrow(/X402_PRIVATE_KEY is not set/);
    expect(sent).toEqual([]);
  });
});
