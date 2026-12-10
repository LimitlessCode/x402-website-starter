/**
 * One purchase, start to finish, with the money steps in a fixed order.
 *
 *   1. read the public listing                     (no key, no money)
 *   2. ask for terms, expect 402                   (no money)
 *   3. pick the offer that this client can pay      (no money)
 *   4. read the amount against the public price     (no money)
 *   5. check the policy                             (no money)
 *   6. write the intent row                         (no money, but now there is a record)
 *   7. send the USDC transfer                       (money)
 *   8. wait for the receipt                         (money)
 *   9. present the proof, read the deliverable      (money already gone)
 *
 * Steps 6 to 9 are the only ones where a crash, a timeout or a rerun can cost something, so the
 * order there is the whole design: the record exists before the money moves, and a nonce is never
 * paid twice.
 */

import { readFile } from "node:fs/promises";
import { createPublicClient, createWalletClient, http, type Address, type Hash } from "viem";
import { base } from "viem/chains";
import { accountFrom } from "./wallet.js";
import { ERC20_TRANSFER_ABI, USDC_BASE, requireAgentKey, type Config } from "./config.js";
import { formatUsd, type MicroUsdc } from "./money.js";
import { Ledger } from "./ledger.js";
import { checkPolicy, parsePolicy, type Policy, type Verdict } from "./policy.js";
import {
  fetchListing,
  requestChallenge,
  resolveAmount,
  submitProof,
  type Accept,
  type Challenge,
  type Listing,
} from "./site.js";

export interface BuyReport {
  listingId: string;
  listing: Listing;
  challenge: Challenge;
  accepted: Accept;
  amountUsd: string;
  amountRaw: string;
  payTo: string;
  nonce: string;
  policy: Verdict;
  dryRun: boolean;
  sent: boolean;
  txHash?: Hash;
  delivered: boolean;
  deliverable?: unknown;
  responseStatus?: number;
  responseBody?: string;
}

export function selectOffer(challenge: Challenge, policy: Policy, site: string): Accept {
  const onBase = challenge.accepts.filter(
    (accept) => accept.network === "eip155:8453" || accept.network === "base" || accept.network === "",
  );
  if (onBase.length === 0) {
    const offered = challenge.accepts.map((a) => `${a.network || "(no network)"}`).join(", ");
    throw new Error(
      `${site} offered ${offered}; this client pays USDC on Base (eip155:8453) only. Nothing was paid.`,
    );
  }
  // Prefer an offer this client can actually settle: several may be on Base with different tokens.
  const payable = onBase.filter((accept) => {
    const currency = accept.currency.toLowerCase();
    return currency === "usdc" || currency === USDC_BASE.toLowerCase();
  });
  if (payable.length === 0) {
    const offered = onBase.map((a) => a.currency || "(no currency)").join(", ");
    throw new Error(
      `${site} offered ${offered} on Base; this client pays USDC (${USDC_BASE}) only. Nothing was paid.`,
    );
  }
  const chosen = payable[0]!;
  if (chosen.network === "") {
    throw new Error(
      "the 402 did not state a network, and this client will not send USDC on a chain it inferred. " +
        "Nothing was paid. Add the network to the challenge handling once it is confirmed.",
    );
  }
  if (policy.network !== chosen.network) {
    throw new Error(`policy is pinned to ${policy.network} but the challenge is on ${chosen.network}`);
  }
  return chosen;
}

export interface BuyOptions {
  config: Config;
  listingId: string;
  confirm: boolean;
  now?: Date;
  /** Injected in tests to avoid a network round trip to the RPC. */
  send?: (args: { to: Address; amount: MicroUsdc }) => Promise<Hash>;
  waitForReceipt?: (hash: Hash) => Promise<{ status: "success" | "reverted" }>;
}

export async function buyListing(options: BuyOptions): Promise<BuyReport> {
  const { config, listingId, confirm } = options;
  const now = options.now ?? new Date();

  const agentKey = requireAgentKey(config);

  const listing = await fetchListing(config.site, listingId);
  if (!listing.active) throw new Error(`listing ${listingId} is not active`);
  if (!/^\d+(\.\d+)?$/.test(listing.priceUsd)) {
    throw new Error(`listing ${listingId} has an unreadable price: ${JSON.stringify(listing.priceUsd)}`);
  }

  const policy = parsePolicy(JSON.parse(await readFileOrDie(config.policyPath)) as unknown);
  const ledger = Ledger.open(config.ledgerPath);
  const challenge = await requestChallenge(config.site, agentKey, listingId);
  const accepted = selectOffer(challenge, policy, config.site);
  const reading = resolveAmount(accepted.amountRaw, listing.priceUsd);

  // A margin, not just "not expired": the transfer still has to be broadcast, mined, and the proof
  // presented. Terms expiring during that window would fail *after* the money had moved, so a
  // challenge with less than this much life left is abandoned before anything is sent.
  const EXPIRY_MARGIN_MS = 30_000;
  if (accepted.expiresAt !== undefined) {
    const remaining = accepted.expiresAt - now.getTime();
    if (remaining <= 0) {
      throw new Error(
        `the terms expired at ${new Date(accepted.expiresAt).toISOString()}; ask for a fresh 402 rather than ` +
          "paying a stale nonce",
      );
    }
    if (remaining < EXPIRY_MARGIN_MS) {
      throw new Error(
        `the terms expire in ${Math.round(remaining / 1000)}s, and the transfer plus the proof cannot be ` +
          "relied on to finish in that window. Ask for a fresh 402 (a new nonce) instead of paying this one",
      );
    }
  }

  const verdict = checkPolicy(
    policy,
    {
      amountUsd: reading.chosen,
      payTo: accepted.payTo,
      network: accepted.network,
      asset: accepted.currency,
    },
    {
      spentTodayUsd: ledger.spentToday(now),
      spentToPayeeTodayUsd: ledger.spentToPayeeToday(accepted.payTo, now),
    },
  );

  const report: BuyReport = {
    listingId,
    listing,
    challenge,
    accepted,
    amountUsd: formatUsd(reading.chosen),
    amountRaw: accepted.amountRaw,
    payTo: accepted.payTo,
    nonce: accepted.nonce,
    policy: verdict,
    dryRun: !confirm,
    sent: false,
    delivered: false,
  };

  if (!verdict.allow) throw Object.assign(new Error(`refused by policy: ${verdict.reason}`), { report });
  if (!confirm) return report;

  const account = accountFrom(config.privateKey);
  if (account.address.toLowerCase() === accepted.payTo.toLowerCase()) {
    throw new Error("the challenge asks the buyer to pay its own address; refusing a no-op payment");
  }

  if (!ledger.neverSent(accepted.nonce, config.site)) {
    throw new Error(
      `nonce ${accepted.nonce} already has a transaction recorded for ${config.site}; ` +
        "not paying again. Inspect the ledger for the earlier attempt.",
    );
  }
  ledger.begin({
    site: config.site,
    listingId,
    nonce: accepted.nonce,
    payTo: accepted.payTo,
    amountUsd: formatUsd(reading.chosen),
    payer: account.address,
    detail: `terms ${accepted.amountRaw} ${accepted.currency} on ${accepted.network}`,
  });

  const publicClient = createPublicClient({ chain: base, transport: http(config.rpcUrl) });
  const walletClient = createWalletClient({ chain: base, transport: http(config.rpcUrl), account });

  const send =
    options.send ??
    (async ({ to, amount }: { to: Address; amount: MicroUsdc }) =>
      walletClient.writeContract({
        address: USDC_BASE,
        abi: ERC20_TRANSFER_ABI,
        functionName: "transfer",
        args: [to, amount],
      }));
  const wait =
    options.waitForReceipt ??
    (async (hash: Hash) => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return { status: receipt.status };
    });

  let txHash: Hash;
  try {
    txHash = await send({ to: accepted.payTo as Address, amount: reading.chosen });
  } catch (error) {
    ledger.transition(accepted.nonce, config.site, "failed", {
      detail: `send failed before broadcast: ${String(error).slice(0, 300)}`,
    });
    throw error;
  }
  ledger.transition(accepted.nonce, config.site, "sent", { txHash });
  report.sent = true;
  report.txHash = txHash;

  const receipt = await wait(txHash);
  if (receipt.status !== "success") {
    ledger.transition(accepted.nonce, config.site, "failed", {
      txHash,
      detail: "the transfer reverted on chain; no proof was presented",
    });
    throw new Error(`transfer ${txHash} reverted on Base; no proof was presented`);
  }
  ledger.transition(accepted.nonce, config.site, "confirmed", { txHash });

  const proof = await submitProof(config.site, agentKey, listingId, {
    nonce: accepted.nonce,
    amountUsd: formatUsd(reading.chosen),
    payer: account.address,
    txHash,
  });
  report.responseStatus = proof.status;
  report.responseBody = proof.text;

  if (proof.status !== 201 && !(proof.ok && proof.status === 200)) {
    ledger.transition(accepted.nonce, config.site, "failed", {
      txHash,
      detail: `proof refused with ${proof.status}: ${proof.text.slice(0, 300)}. Do NOT retry blindly.`,
    });
    throw new Error(
      `the payment was sent (${txHash}) but the seller did not accept the proof: ${proof.status} ${proof.text.slice(0, 300)}\n` +
        "The money has left the wallet. Do not rerun this; check the order on the site and the transaction on Base.",
    );
  }

  ledger.transition(accepted.nonce, config.site, "proved", { txHash });
  const body = typeof proof.json === "object" && proof.json !== null ? (proof.json as Record<string, unknown>) : {};
  report.delivered = true;
  report.deliverable = body.deliverable ?? body.order ?? body;

  return report;
}

async function readFileOrDie(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new Error(
      `no policy file at ${path}. Copy policy.json from the repo root, or set X402_POLICY. ` +
        "This client does not pay without caps.",
    );
  }
}

/** Exported for the CLI's dry-run output. */
export function spendSummary(policy: Policy, ledger: Ledger, now: Date = new Date()): string {
  return `${formatUsd(ledger.spentToday(now))} of ${formatUsd(policy.per_day_usd)} spent today`;
}
