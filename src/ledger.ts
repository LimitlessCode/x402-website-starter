/**
 * A local, append-only record of every attempt to spend, written before money can move.
 *
 * Two properties matter more than the format:
 *
 * 1. The `intent` row is written **before** the transaction is broadcast. If the process dies
 *    between "about to send" and "sent", the record still exists, so the next run knows a transfer
 *    may be in flight instead of paying twice.
 * 2. A nonce is used once. Re-running a purchase creates a new attempt with the same nonce only
 *    when the previous attempt is recorded as failed *and* nothing was sent.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseUsd, type MicroUsdc } from "./money.js";

export type LedgerState = "intent" | "sent" | "confirmed" | "proved" | "failed";

export interface Entry {
  ts: number;
  state: LedgerState;
  site: string;
  listingId: string;
  nonce: string;
  payTo: string;
  amountUsd: string;
  payer: string;
  txHash?: string;
  detail?: string;
}

/** States after which money may have left the wallet, or is about to. Counted against the daily cap. */
const SPENDING_STATES: ReadonlySet<LedgerState> = new Set<LedgerState>(["intent", "sent", "confirmed", "proved"]);

/**
 * True when no row for this nonce could correspond to a transfer on chain.
 *
 * The test is the absence of a hash rather than a list of states: `sent`, `confirmed` and `proved`
 * are only ever written after a hash exists, so a hash is the fact that matters and the states are
 * just the story around it.
 */
function nothingWasBroadcast(rows: readonly Entry[]): boolean {
  return rows.every((row) => row.txHash === undefined && (row.state === "intent" || row.state === "failed"));
}

function key(site: string, nonce: string): string {
  return `${site}|${nonce}`;
}

function dayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export class Ledger {
  private entries: Entry[] = [];

  private constructor(readonly path: string) {}

  /** Read existing lines, or start an empty ledger. A malformed line is an error, not skipped. */
  static open(path: string): Ledger {
    const ledger = new Ledger(path);
    if (existsSync(path)) {
      const text = readFileSync(path, "utf8");
      for (const [i, line] of text.split("\n").entries()) {
        if (line.trim() === "") continue;
        try {
          ledger.entries.push(JSON.parse(line) as Entry);
        } catch {
          throw new Error(`${path}:${i + 1} is not valid JSON; refusing to guess at a ledger`);
        }
      }
    }
    return ledger;
  }

  all(): readonly Entry[] {
    return this.entries;
  }

  /** Every row ever written for this nonce, oldest first. */
  history(nonce: string, site: string): Entry[] {
    return this.entries.filter((e) => e.nonce === nonce && e.site === site);
  }

  /** True when this nonce has been seen at all, whatever the state. */
  seen(nonce: string, site: string): boolean {
    return this.entries.some((e) => e.nonce === nonce && e.site === site);
  }

  /**
   * Record a new attempt.
   *
   * A nonce that was attempted and **never broadcast** may be attempted again: the first try cost
   * nothing, and the common causes (no gas, an RPC that timed out) are exactly the ones worth
   * retrying. A nonce with a transaction against it may not, because a second payment for the same
   * order is the failure this class exists to prevent.
   */
  begin(entry: Omit<Entry, "ts" | "state">): Entry {
    const rows = this.history(entry.nonce, entry.site);
    if (rows.length > 0 && !nothingWasBroadcast(rows)) {
      const tx = rows.find((row) => row.txHash !== undefined)?.txHash;
      throw new Error(
        `nonce ${entry.nonce} is already in the ledger (${rows.map((r) => r.state).join(" → ")})` +
          (tx === undefined ? "" : ` with transaction ${tx}`) +
          "; refusing to pay it again",
      );
    }
    const row: Entry = { ...entry, ts: Date.now(), state: "intent" };
    this.write(row);
    return row;
  }

  /** Append a later state for a nonce that is already recorded. */
  transition(nonce: string, site: string, state: LedgerState, extra: Partial<Entry> = {}): Entry {
    const rows = this.history(nonce, site);
    const last = rows[rows.length - 1];
    if (last === undefined) throw new Error(`nonce ${nonce} was never recorded; nothing to update`);
    const row: Entry = { ...last, ...extra, ts: Date.now(), state };
    this.write(row);
    return row;
  }

  private write(row: Entry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    this.entries.push(row);
  }

  /** Spend counted against the daily cap for the day containing `now`. */
  spentToday(now: Date = new Date()): MicroUsdc {
    const day = dayKey(now.getTime());
    return this.spentOn("", day);
  }

  spentToPayeeToday(payTo: string, now: Date = new Date()): MicroUsdc {
    const day = dayKey(now.getTime());
    return this.spentOn(payTo.toLowerCase(), day);
  }

  /**
   * Spend for one day, counted once per nonce rather than once per row.
   *
   * The row that decides is the **latest** one for the nonce: `intent → sent → confirmed → proved` is
   * one payment, not four, and a plain sum over rows would report four times the real spend. A nonce
   * whose latest state is `failed` counts only if it carries a transaction hash, because a failure
   * after broadcast may still have moved money, while a failure before broadcast did not.
   */
  private spentOn(payTo: string, day: string): MicroUsdc {
    const latest = new Map<string, Entry>();
    for (const entry of this.entries) {
      latest.set(`${entry.site}|${entry.nonce}`, entry);
    }
    let total = 0n;
    for (const entry of latest.values()) {
      if (dayKey(entry.ts) !== day) continue;
      if (payTo !== "" && entry.payTo.toLowerCase() !== payTo) continue;
      const counts = entry.state === "failed" ? entry.txHash !== undefined : SPENDING_STATES.has(entry.state);
      if (!counts) continue;
      total += parseUsd(entry.amountUsd);
    }
    return total;
  }

  /** True when this nonce was recorded but never got as far as a transaction hash. */
  neverSent(nonce: string, site: string): boolean {
    const rows = this.history(nonce, site);
    return rows.length === 0 || nothingWasBroadcast(rows);
  }
}

/** Nonces from the site are opaque strings; normalise for comparison only. */
export function normaliseNonce(nonce: string): string {
  return nonce.trim();
}

/** `key` is exported for tests that need the same grouping. */
export const ledgerKey = key;
