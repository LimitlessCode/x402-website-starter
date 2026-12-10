/**
 * The same purchase, exposed as a tool an LLM can call.
 *
 * The tool takes a listing id and nothing else. It cannot be told an amount, an address, a chain or a
 * token: those come from the 402 and are checked against the policy. That is the whole reason the
 * signature is this narrow — a model that cannot express "pay 40 USDC to this address" cannot be
 * talked into doing it by a prompt, a webpage, or an injected line in someone else's listing text.
 *
 * Wire it into OpenAI, Anthropic, or a hand-rolled loop; the shape below is the common subset.
 */

import { buyListing, type BuyReport } from "./pay.js";
import type { Accept } from "./site.js";
import { hasAgentKey, requireAgentKey, type Config } from "./config.js";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
}

export const tools: ToolDefinition[] = [
  {
    name: "list_x402_websites_listings",
    description:
      "List what shops on x402.website sell, with prices in USD. Read-only and free: does not pay for anything.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "inspect_x402_website_listing",
    description:
      "Get one listing's price and, if an agent key is configured, the exact payment terms it asks for. Free: does not pay for anything.",
    parameters: {
      type: "object",
      properties: { listing_id: { type: "string", description: "A listing id such as lst_49158ac9" } },
      required: ["listing_id"],
      additionalProperties: false,
    },
  },
  {
    name: "buy_x402_website_listing",
    description:
      "Buy one listing. Spends real USDC on Base, subject to the operator's policy caps. The amount and payee " +
      "come from the seller's 402 terms and cannot be set here. Set confirm to false for a price quote.",
    parameters: {
      type: "object",
      properties: {
        listing_id: { type: "string", description: "A listing id such as lst_49158ac9" },
        confirm: {
          type: "boolean",
          description: "false quotes the price without paying; true sends the payment if the policy allows it",
        },
      },
      required: ["listing_id", "confirm"],
      additionalProperties: false,
    },
  },
];

/** The result an agent gets back: structured, and never the private key. */
export type ToolResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; hint?: string };

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  config: Config,
): Promise<ToolResult> {
  const { fetchListing, fetchListings, requestChallenge } = await import("./site.js");
  const listingId = typeof args.listing_id === "string" ? args.listing_id : undefined;

  try {
    switch (name) {
      case "list_x402_websites_listings": {
        const listings = await fetchListings(config.site);
        return {
          ok: true,
          data: listings.map((l) => ({ id: l.id, handle: `@${l.handle}`, title: l.title, price_usd: l.priceUsd })),
        };
      }
      case "inspect_x402_website_listing": {
        if (listingId === undefined) return { ok: false, error: "listing_id is required" };
        const listing = await fetchListing(config.site, listingId);
        if (!hasAgentKey(config)) return { ok: true, data: { listing, terms: null } };
        const challenge = await requestChallenge(config.site, requireAgentKey(config), listingId);
        return { ok: true, data: { listing, terms: challenge.accepts.map(stripRaw) } };
      }
      case "buy_x402_website_listing": {
        if (listingId === undefined) return { ok: false, error: "listing_id is required" };
        const confirm = args.confirm === true;
        const report = await buyListing({ config, listingId, confirm });
        return { ok: true, data: summarise(report) };
      }
      default:
        return { ok: false, error: `unknown tool: ${name}` };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const hint = message.includes("refused by policy")
      ? "The operator's caps are lower than this price. Do not retry; report the refusal."
      : undefined;
    return hint === undefined ? { ok: false, error: message } : { ok: false, error: message, hint };
  }
}

function stripRaw(accept: Accept): Omit<Accept, "raw"> {
  const { raw: _raw, ...rest } = accept;
  return rest;
}

function summarise(report: BuyReport): Record<string, unknown> {
  return {
    listing_id: report.listingId,
    title: report.listing.title,
    price_usd: report.listing.priceUsd,
    amount_sent_usd: report.sent ? report.amountUsd : null,
    quoted_amount_usd: report.dryRun ? report.amountUsd : undefined,
    pay_to: report.payTo,
    dry_run: report.dryRun,
    sent: report.sent,
    tx_hash: report.txHash ?? null,
    delivered: report.delivered,
    deliverable: report.deliverable ?? null,
    policy: report.policy,
  };
}
