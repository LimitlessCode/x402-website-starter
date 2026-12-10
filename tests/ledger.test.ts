import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/ledger.js";

function freshLedger() {
  const dir = mkdtempSync(join(tmpdir(), "x402shop-"));
  return { dir, path: join(dir, "ledger.jsonl") };
}

const base = {
  site: "https://x402.website",
  listingId: "lst_1",
  payTo: "0x1111111111111111111111111111111111111111",
  amountUsd: "0.25",
  payer: "0x3333333333333333333333333333333333333333",
};

describe("the ledger", () => {
  it("refuses a second payment for a nonce that was paid", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "sent", { txHash: "0xabc" as const });
    expect(() => ledger.begin({ ...base, nonce: "n1" })).toThrow(/already in the ledger \(intent → sent\)/);
  });

  it("appends state changes for a nonce instead of rewriting it", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "sent", { txHash: "0xabc" as const });
    const rows = Ledger.open(path).history("n1", base.site);
    expect(rows.map((r) => r.state)).toEqual(["intent", "sent"]);
    expect(rows[1]?.txHash).toBe("0xabc");
  });

  it("survives a reopen with the states intact", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "proved");
    const reopened = Ledger.open(path);
    expect(reopened.history("n1", base.site).map((r) => r.state)).toEqual(["intent", "proved"]);
  });

  it("counts an intent row as money that may be gone", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    expect(ledger.spentToday()).toBe(250_000n);
  });

  it("does not count a failed attempt", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "failed");
    expect(ledger.spentToday()).toBe(0n);
  });

  it("adds up several attempts to the same payee separately from the day total", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.begin({ ...base, nonce: "n2", amountUsd: "0.1" });
    ledger.begin({ ...base, nonce: "n3", amountUsd: "0.5", payTo: "0x2222222222222222222222222222222222222222" });
    expect(ledger.spentToday()).toBe(850_000n);
    expect(ledger.spentToPayeeToday(base.payTo)).toBe(350_000n);
  });

  it("knows when an attempt never reached a transaction", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    expect(ledger.neverSent("n1", base.site)).toBe(true);
    ledger.transition("n1", base.site, "sent", { txHash: "0xabc" as const });
    expect(ledger.neverSent("n1", base.site)).toBe(false);
  });

  it("allows a retry when nothing was ever broadcast", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "failed", { detail: "insufficient funds for gas" });
    expect(ledger.neverSent("n1", base.site)).toBe(true);
    expect(() => ledger.begin({ ...base, nonce: "n1" })).not.toThrow();
  });

  it("refuses a retry once a transaction exists, and names it", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "sent", { txHash: "0xdead" as const });
    expect(ledger.neverSent("n1", base.site)).toBe(false);
    expect(() => ledger.begin({ ...base, nonce: "n1" })).toThrow(/with transaction 0xdead/);
  });

  it("counts a nonce once however many times it was attempted", () => {
    const { path } = freshLedger();
    const ledger = Ledger.open(path);
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "failed", { detail: "no gas" });
    ledger.begin({ ...base, nonce: "n1" });
    ledger.transition("n1", base.site, "sent", { txHash: "0xabc" as const });
    expect(ledger.spentToday()).toBe(250_000n);
  });

  it("refuses to read a ledger it cannot parse", () => {
    const { path } = freshLedger();
    Ledger.open(path).begin({ ...base, nonce: "n1" });
    const text = readFileSync(path, "utf8");
    writeFileSync(path, `${text}not json\n`);
    expect(() => Ledger.open(path)).toThrow(/not valid JSON/);
  });
});
