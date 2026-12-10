/**
 * The x402.website HTTP surface a buyer touches.
 *
 * Three endpoints, in the order a purchase uses them:
 *
 *   GET  /api/v2/market/listings                 public directory
 *   GET  /api/v2/market/listing/<id>             public listing detail (price, seller, delivery)
 *   POST /api/v1/agent/market/purchase           with `x-agent-key`: 402 terms, then 201 on proof
 *
 * The 402 body is parsed tolerantly and the raw text is always kept, because the one thing this
 * repo must never do is guess at a wire format: the field names below are the documented ones, and
 * `inspect` prints the raw body so the first real 402 can be compared against this file.
 */

import { isAddress } from "viem";
import { formatUsd, parseUsd, type MicroUsdc } from "./money.js";

export interface Listing {
  id: string;
  handle: string;
  title: string;
  /** Decimal USD as the site states it. */
  priceUsd: string;
  kind: string;
  active: boolean;
  deliveryNote?: string;
}

export type HttpResult =
  | { ok: true; status: number; json: unknown; text: string }
  | { ok: false; status: number; json: unknown; text: string };

async function call(url: string, init?: RequestInit): Promise<HttpResult> {
  const response = await fetch(url, init);
  const text = await response.text();
  let json: unknown = undefined;
  try {
    json = text === "" ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return response.ok
    ? { ok: true, status: response.status, json, text }
    : { ok: false, status: response.status, json, text };
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export async function fetchListings(site: string): Promise<Listing[]> {
  const result = await call(`${site}/api/v2/market/listings`);
  if (!result.ok) throw new Error(`${site} listing directory answered ${result.status}: ${result.text.slice(0, 200)}`);
  const body = asObject(result.json);
  const rows = body?.listings;
  if (!Array.isArray(rows)) throw new Error(`listing directory had no listings array: ${result.text.slice(0, 200)}`);
  return rows.map((row) => normaliseListing(asObject(row) ?? {}));
}

function normaliseListing(obj: Record<string, unknown>): Listing {
  const listing: Listing = {
    id: String(obj.id ?? ""),
    handle: String(obj.handle ?? ""),
    title: String(obj.title ?? ""),
    priceUsd: String(obj.priceUsd ?? ""),
    kind: String(obj.kind ?? ""),
    active: obj.active !== false,
  };
  if (typeof obj.deliveryNote === "string" && obj.deliveryNote !== "") listing.deliveryNote = obj.deliveryNote;
  return listing;
}

export async function fetchListing(site: string, listingId: string): Promise<Listing> {
  const result = await call(`${site}/api/v2/market/listing/${encodeURIComponent(listingId)}`);
  if (!result.ok) throw new Error(`${site} answered ${result.status} for ${listingId}: ${result.text.slice(0, 200)}`);
  const body = asObject(result.json);
  const listing = asObject(body?.listing);
  if (listing === undefined) throw new Error(`listing ${listingId} came back without a listing object`);
  return normaliseListing(listing);
}

/** One entry of `accepts[]`, normalised, with the raw object kept for the record. */
export interface Accept {
  scheme: string;
  network: string;
  currency: string;
  payTo: string;
  nonce: string;
  /** `maxAmountRequired` exactly as stated. Interpretation is a separate, explicit step. */
  amountRaw: string;
  /** Milliseconds since epoch, or undefined when the challenge gave no usable expiry. */
  expiresAt: number | undefined;
  raw: Record<string, unknown>;
}

export interface Challenge {
  status: number;
  accepts: Accept[];
  /** The 402 body as text. Printed by `inspect`, stored in the ledger on a send. */
  rawText: string;
}

function firstString(obj: Record<string, unknown>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = obj[name];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

function toMillis(value: unknown): number | undefined {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && value !== "") {
    if (/^\d+$/.test(value)) return toMillis(Number(value));
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

export function parseAccepts(body: unknown): Accept[] {
  // Documented as {code:"payment_required", accepts:[...]}; tolerate a bare array of terms.
  const obj = asObject(body);
  const rawAccepts = Array.isArray(body) ? body : Array.isArray(obj?.accepts) ? obj.accepts : [];
  const accepts: Accept[] = [];
  for (const entry of rawAccepts) {
    const item = asObject(entry);
    if (item === undefined) continue;
    const amountRaw = firstString(item, ["maxAmountRequired", "amountRequired", "amount", "maxAmount"]);
    const payTo = firstString(item, ["payTo", "pay_to", "address"]);
    const nonce = firstString(item, ["nonce", "id"]);
    if (amountRaw === undefined || payTo === undefined || nonce === undefined) continue;
    const accept: Accept = {
      scheme: firstString(item, ["scheme"]) ?? "exact",
      network: firstString(item, ["network", "chainId"]) ?? "",
      currency: firstString(item, ["currency", "asset"]) ?? "",
      payTo,
      nonce,
      amountRaw,
      expiresAt: toMillis(item.expiresAt ?? item.expires ?? item.validUntil),
      raw: item,
    };
    if (isAddress(payTo, { strict: false }) === false) continue;
    accepts.push(accept);
  }
  return accepts;
}

/** Ask for the terms: the first call, deliberately without a payment header. */
export async function requestChallenge(
  site: string,
  agentKey: string,
  listingId: string,
): Promise<Challenge> {
  const result = await call(`${site}/api/v1/agent/market/purchase`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-key": agentKey },
    body: JSON.stringify({ listingId }),
  });
  if (result.status === 401) {
    throw new Error(
      `${site} refused the agent key (401): ${result.text.slice(0, 200)}\n` +
        "Create or re-scope it at " + site + " (Agent API Manager). Buying needs the write scope.",
    );
  }
  if (result.status !== 402) {
    throw new Error(
      `expected a 402 with payment terms from ${site}, got ${result.status}. ` +
        `Nothing was paid. Body: ${result.text.slice(0, 300)}`,
    );
  }
  const accepts = parseAccepts(result.json);
  if (accepts.length === 0) {
    throw new Error(
      `the 402 from ${site} carried no usable payment terms. Raw body: ${result.text.slice(0, 400)}`,
    );
  }
  return { status: result.status, accepts, rawText: result.text };
}

export interface Proof {
  nonce: string;
  amountUsd: string;
  payer: string;
  txHash: string;
}

export function encodeProof(proof: Proof): string {
  return Buffer.from(JSON.stringify(proof), "utf8").toString("base64");
}

/** Present the proof. A 402 back means the seller did not accept it — never auto-retry after this. */
export async function submitProof(
  site: string,
  agentKey: string,
  listingId: string,
  proof: Proof,
): Promise<HttpResult> {
  return call(`${site}/api/v1/agent/market/purchase`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-agent-key": agentKey,
      "x402-payment": encodeProof(proof),
    },
    body: JSON.stringify({ listingId }),
  });
}

/**
 * Two readings of an integer amount, and the reason they cannot be guessed apart.
 *
 * `maxAmountRequired` is documented as a required amount but not as to whether it is decimal USD
 * ("0.25") or 6-decimal units ("250000"). Reading "250000" the wrong way is a 1,000,000x error in
 * either direction, so the amount is never inferred from the string alone: it is matched against the
 * price on the public listing, which needs no key and no payment.
 */
export interface AmountReading {
  chosen: MicroUsdc;
  raw: string;
  /** Every reading that was considered, largest first, with what it means in USD. */
  considered: Array<{ usd: string; micro: MicroUsdc; how: string }>;
}

export function resolveAmount(amountRaw: string, listingPriceUsd: string): AmountReading {
  const expected = parseUsd(listingPriceUsd);
  const trimmed = amountRaw.trim();
  const considered: Array<{ usd: string; micro: MicroUsdc; how: string }> = [];

  if (trimmed.includes(".")) {
    const micro = parseUsd(trimmed);
    considered.push({ micro, usd: formatUsd(micro), how: "decimal USD as written" });
  } else {
    const asUnits = BigInt(trimmed);
    const asDecimal = parseUsd(trimmed);
    considered.push({ micro: asUnits, usd: formatUsd(asUnits), how: "6-decimal units" });
    if (asDecimal !== asUnits) {
      considered.push({ micro: asDecimal, usd: formatUsd(asDecimal), how: "decimal USD" });
    }
  }

  const matches = considered.filter((candidate) => candidate.micro === expected);
  if (matches.length === 1) {
    const match = matches[0]!;
    return { chosen: match.micro, raw: trimmed, considered };
  }
  const readings = considered
    .map((c) => `  read as ${c.how}: ${c.usd} USD (${c.micro.toString()} units)`)
    .join("\n");
  throw new Error(
    `cannot read the amount ${JSON.stringify(trimmed)} with confidence: the listing says ${listingPriceUsd} USD ` +
      `(${expected.toString()} units) and ${matches.length === 0 ? "no reading matches" : "more than one reading matches"}.\n` +
      `readings considered:\n${readings}\n` +
      "Fix this in resolveAmount() in src/site.ts once, deliberately, rather than letting the client guess.",
  );
}
