/**
 * The caps, and the only place that decides whether money may move.
 *
 * The rule this file exists to enforce: a model (or a bug) may choose *what* to buy, never *how
 * much*, *whom to pay*, or *on what chain*. Those four facts come from the challenge and are checked
 * here against a policy the operator wrote down in advance.
 */

import { isAddress } from "viem";
import { formatUsd, parseUsd, type MicroUsdc } from "./money.js";
import { ACCEPTED_CURRENCIES, ACCEPTED_NETWORKS, BASE_NETWORK, USDC_BASE } from "./config.js";

export interface Policy {
  network: string;
  asset: string;
  per_payment_usd: MicroUsdc;
  per_day_usd: MicroUsdc;
  allowlist: string[];
  deny_unlisted: boolean;
}

export interface SpendTotals {
  /** Everything this ledger counts as spent today, including attempts that may have sent money. */
  spentTodayUsd: MicroUsdc;
  spentToPayeeTodayUsd: MicroUsdc;
}

export type Verdict = { allow: true } | { allow: false; reason: string };

const KNOWN_KEYS = new Set([
  "network",
  "asset",
  "per_payment_usd",
  "per_day_usd",
  "allowlist",
  "deny_unlisted",
  "note",
]);

/**
 * Parse a policy file strictly.
 *
 * Unknown keys are an error, not a warning: a typo like `"daily_usd"` that is silently ignored is a
 * policy that does not do what its author thinks it does.
 */
export function parsePolicy(raw: unknown): Policy {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("policy must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`policy has an unknown key: ${key}`);
  }

  const network = String(obj.network ?? "");
  if (!ACCEPTED_NETWORKS.includes(network as (typeof ACCEPTED_NETWORKS)[number])) {
    throw new Error(`policy network must be ${BASE_NETWORK} (Base mainnet), got ${network || "(missing)"}`);
  }
  const asset = String(obj.asset ?? "");
  const assetOk =
    ACCEPTED_CURRENCIES.includes(asset as (typeof ACCEPTED_CURRENCIES)[number]) ||
    asset.toLowerCase() === USDC_BASE.toLowerCase();
  if (!assetOk) throw new Error(`policy asset must be USDC on Base, got ${asset || "(missing)"}`);

  const perPayment = parseUsd(String(obj.per_payment_usd ?? ""));
  const perDay = parseUsd(String(obj.per_day_usd ?? ""));
  if (perPayment <= 0n) throw new Error("per_payment_usd must be greater than zero");
  if (perDay <= 0n) throw new Error("per_day_usd must be greater than zero");
  if (perPayment > perDay) {
    throw new Error(
      `per_payment_usd (${formatUsd(perPayment)}) exceeds per_day_usd (${formatUsd(perDay)}); ` +
        "the daily cap would make the payment cap unreachable",
    );
  }

  const rawAllow = obj.allowlist ?? [];
  if (!Array.isArray(rawAllow)) throw new Error("allowlist must be an array of addresses");
  const allowlist = rawAllow.map((entry) => {
    const addr = String(entry);
    if (!isAddress(addr, { strict: false })) throw new Error(`allowlist entry is not an address: ${addr}`);
    return addr.toLowerCase();
  });

  const denyUnlisted = obj.deny_unlisted ?? false;
  if (typeof denyUnlisted !== "boolean") throw new Error("deny_unlisted must be true or false");
  if (denyUnlisted && allowlist.length === 0) {
    throw new Error("deny_unlisted is true but the allowlist is empty: every payment would be refused");
  }

  return {
    network,
    asset,
    per_payment_usd: perPayment,
    per_day_usd: perDay,
    allowlist,
    deny_unlisted: denyUnlisted,
  };
}

export interface PaymentRequest {
  amountUsd: MicroUsdc;
  payTo: string;
  /** `network` as the challenge stated it. */
  network: string;
  /** `currency` as the challenge stated it. */
  asset: string;
}

/**
 * The gate. Every reason for refusing is spelled out, because "denied" with no reason is how an
 * operator ends up raising a cap to make an error go away.
 */
export function checkPolicy(policy: Policy, request: PaymentRequest, spend: SpendTotals): Verdict {
  if (!ACCEPTED_NETWORKS.includes(request.network as (typeof ACCEPTED_NETWORKS)[number])) {
    return {
      allow: false,
      reason: `the challenge is on network ${request.network}, this client only pays on ${BASE_NETWORK}`,
    };
  }
  const assetOk =
    ACCEPTED_CURRENCIES.includes(request.asset as (typeof ACCEPTED_CURRENCIES)[number]) ||
    request.asset.toLowerCase() === USDC_BASE.toLowerCase();
  if (!assetOk) {
    return { allow: false, reason: `the challenge is denominated in ${request.asset}, this client only pays USDC` };
  }
  if (!isAddress(request.payTo, { strict: false })) {
    return { allow: false, reason: `payTo is not an address: ${request.payTo}` };
  }

  const payTo = request.payTo.toLowerCase();
  if (policy.deny_unlisted && !policy.allowlist.includes(payTo)) {
    return { allow: false, reason: `${request.payTo} is not on the allowlist and deny_unlisted is set` };
  }
  if (request.amountUsd > policy.per_payment_usd) {
    return {
      allow: false,
      reason: `${formatUsd(request.amountUsd)} exceeds the per-payment cap of ${formatUsd(policy.per_payment_usd)}`,
    };
  }
  if (spend.spentTodayUsd + request.amountUsd > policy.per_day_usd) {
    return {
      allow: false,
      reason:
        `${formatUsd(request.amountUsd)} would take today's spend to ` +
        `${formatUsd(spend.spentTodayUsd + request.amountUsd)}, over the daily cap of ${formatUsd(policy.per_day_usd)}`,
    };
  }
  return { allow: true };
}
