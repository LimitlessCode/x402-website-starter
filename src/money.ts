/**
 * USDC amounts as integers.
 *
 * Every amount in this repo is a `bigint` of 6-decimal units (`1 USDC = 1_000_000n`). There is no
 * `number` on the money path: `0.1 + 0.2` in floating point is the kind of bug that costs a
 * hundredth of a cent per call and nobody notices until the ledger does not reconcile.
 */

export const USDC_DECIMALS = 6;
const SCALE = 10n ** BigInt(USDC_DECIMALS);

/** 6-decimal units. */
export type MicroUsdc = bigint;

/**
 * Parse a decimal USD string ("0.25", "12", "0.000001") into 6-decimal units.
 *
 * Strict on purpose: more than six decimals is rejected rather than rounded, because rounding
 * someone's price is how you pay a different price than the one you were quoted.
 */
export function parseUsd(input: string): MicroUsdc {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not a decimal amount: ${JSON.stringify(input)}`);
  const [whole = "0", frac = ""] = s.split(".");
  if (frac.length > USDC_DECIMALS) {
    throw new Error(`more than ${USDC_DECIMALS} decimals: ${JSON.stringify(input)}`);
  }
  return BigInt(whole) * SCALE + BigInt(frac.padEnd(USDC_DECIMALS, "0") || "0");
}

/** Render 6-decimal units as a decimal string with no trailing zeros ("0.25", "1", "0.010001"). */
export function formatUsd(amount: MicroUsdc): string {
  if (amount < 0n) throw new Error("negative amount");
  const whole = amount / SCALE;
  const frac = (amount % SCALE).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return frac === "" ? whole.toString() : `${whole}.${frac}`;
}

/** Add, for spend totals. */
export function plus(a: MicroUsdc, b: MicroUsdc): MicroUsdc {
  return a + b;
}
