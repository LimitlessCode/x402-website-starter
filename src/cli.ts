#!/usr/bin/env node
/**
 * `x402shop` — the commands a human runs once and an agent runs thereafter.
 *
 *   wallet new        create a hot wallet (writes .env, never prints the key)
 *   wallet show       the address and its balances
 *   wallet check      can this wallet afford one payment plus gas?
 *   listings          the public directory (works with no key, no money)
 *   inspect <id>      the real 402 terms, both amount readings, the policy verdict
 *   buy <id>          the whole purchase; dry run unless --confirm
 *   ledger            what has been attempted and what it cost
 */

import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { hasAgentKey, loadConfig, requireAgentKey, USDC_DECIMALS, USDC_BASE } from "./config.js";
import { accountFrom, newWallet, walletStatus } from "./wallet.js";
import { formatUsd } from "./money.js";
import { Ledger } from "./ledger.js";
import { parsePolicy } from "./policy.js";
import { fetchListing, fetchListings, requestChallenge, resolveAmount } from "./site.js";
import { buyListing, selectOffer, spendSummary } from "./pay.js";

function json(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function readPolicyFile(path: string) {
  if (!existsSync(path)) fail(`no policy file at ${path}. Copy policy.json from the repo root, or set X402_POLICY.`);
  return parsePolicy(JSON.parse(readFileSync(path, "utf8")) as unknown);
}

const FUNDING = `
Fund it (Base mainnet, chain id 8453):
  USDC   ${USDC_BASE}
  ETH    a little for gas — a few cents is plenty for a handful of transfers

Send USDC on **Base**, not Ethereum mainnet. Cheapest route is a withdrawal from an exchange that
supports Base, or a bridge, but check the network before sending: USDC sent on the wrong chain is
recoverable only by you, and this wallet cannot help.
`.trim();

const main = async (): Promise<void> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      write: { type: "boolean", default: false },
      confirm: { type: "boolean", default: false },
      pretty: { type: "boolean", default: false },
      id: { type: "string" },
    },
  });

  const [command, argument] = positionals;
  const config = loadConfig();

  switch (command) {
    case "wallet": {
      const action = argument ?? "show";
      if (action === "new") {
        const wallet = newWallet();
        if (values.write) {
          const envPath = ".env";
          let agentKey = "x402_live_replace_me";
          if (existsSync(envPath)) {
            const existing = readFileSync(envPath, "utf8");
            if (/^X402_PRIVATE_KEY=0x[0-9a-fA-F]{64}$/m.test(existing)) {
              fail(
                ".env already holds a private key. Refusing to overwrite a wallet that may have funds: " +
                  "move .env aside first if you really want a new one.",
              );
            }
            const kept = existing.match(/^X402_AGENT_KEY=(.+)$/m)?.[1]?.trim();
            if (kept !== undefined && kept !== "" && !/replace|changeme|example/i.test(kept)) {
              agentKey = kept;
              process.stderr.write("kept the existing X402_AGENT_KEY from .env\n");
            }
          }
          const body = [
            `X402_AGENT_KEY=${agentKey}`,
            `X402_PRIVATE_KEY=${wallet.privateKey}`,
            "BASE_RPC_URL=https://mainnet.base.org",
            "X402_POLICY=./policy.json",
            "X402_LEDGER=./ledger.jsonl",
            "",
          ].join("\n");
          writeFileSync(envPath, body, { mode: 0o600 });
          // writeFileSync only applies `mode` when it creates the file, so set it again for the
          // case where .env already existed: a key file readable by anyone else is a key leak.
          chmodSync(envPath, 0o600);
          process.stdout.write(`wrote ${envPath} with mode 600\n\n`);
        } else {
          process.stdout.write(
            `private key (store it, it is not shown again):\n  ${wallet.privateKey}\n\n`,
          );
        }
        process.stdout.write(`address:\n  ${wallet.address}\n\n${FUNDING}\n`);
        process.stdout.write(
          `\n\nnext: paste your agent key into .env as X402_AGENT_KEY, then\n  npm run wallet:check\n`,
        );
        return;
      }
      const account = accountFrom(config.privateKey);
      const policy = existsSync(config.policyPath) ? readPolicyFile(config.policyPath) : undefined;
      const status = await walletStatus(config.rpcUrl, account.address, policy?.per_payment_usd);
      if (action === "show") {
        json(status);
        return;
      }
      if (action === "check") {
        const needsGas = status.eth === "0";
        json({
          ...status,
          usdcRaw: status.usdcRaw.toString(),
          per_payment_cap_usd: policy === undefined ? null : formatUsd(policy.per_payment_usd),
          can_pay_one: status.usdcRaw > 0n,
          has_gas: !needsGas,
          verdict:
            status.usdcRaw === 0n
              ? "this wallet has no USDC on Base yet"
              : needsGas
                ? "has USDC but no ETH: the transfer will fail without gas"
                : "ready",
        });
        return;
      }
      fail(`unknown wallet action: ${action}. Use new, show or check.`);
    }

    case "listings": {
      const listings = await fetchListings(config.site);
      json(
        listings.map((l) => ({
          id: l.id,
          handle: `@${l.handle}`,
          title: l.title,
          price_usd: l.priceUsd,
          kind: l.kind,
          active: l.active,
        })),
      );
      return;
    }

    case "inspect": {
      const listingId = values.id ?? argument;
      if (listingId === undefined) fail("usage: x402shop inspect <listingId>");
      const listing = await fetchListing(config.site, listingId);
      const policy = readPolicyFile(config.policyPath);
      if (!hasAgentKey(config)) {
        json({
          listing,
          note: "no usable X402_AGENT_KEY, so the 402 terms cannot be requested. The price above is public and cost nothing.",
        });
        return;
      }
      const challenge = await requestChallenge(config.site, requireAgentKey(config), listingId);
      // Show the offer the buyer would actually pay, not merely the first one the server listed.
      let accept = challenge.accepts[0]!;
      let selection: string | undefined;
      try {
        accept = selectOffer(challenge, policy, config.site);
      } catch (error) {
        selection = (error as Error).message;
      }
      let reading;
      try {
        reading = resolveAmount(accept.amountRaw, listing.priceUsd);
      } catch (error) {
        reading = { error: String(error) };
      }
      json({
        selected_offer: selection ?? `${accept.currency} on ${accept.network}`,
        listing,
        offers: challenge.accepts.map((a) => ({
          scheme: a.scheme,
          network: a.network,
          currency: a.currency,
          pay_to: a.payTo,
          nonce: a.nonce,
          amount_raw: a.amountRaw,
          expires_at: a.expiresAt === undefined ? null : new Date(a.expiresAt).toISOString(),
        })),
        amount: reading,
        policy_path: config.policyPath,
        caps: { per_payment_usd: formatUsd(policy.per_payment_usd), per_day_usd: formatUsd(policy.per_day_usd) },
        usdc_contract: USDC_BASE,
        usdc_decimals: USDC_DECIMALS,
        raw_402: values.pretty ? challenge.rawText : undefined,
        note: "read the terms here before buying; this command spent nothing",
      });
      return;
    }

    case "buy": {
      const listingId = values.id ?? argument;
      if (listingId === undefined) fail("usage: x402shop buy <listingId> [--confirm]");
      if (values.confirm) {
        process.stderr.write(
          "confirm: this will send real USDC on Base mainnet. Ctrl-C now if that is not what you meant.\n",
        );
      }
      const report = await buyListing({ config, listingId, confirm: values.confirm });
      const { challenge, ...rest } = report;
      json({
        ...rest,
        terms_raw: values.pretty ? challenge.rawText : undefined,
        next: report.sent
          ? "check the order on the site; the ledger has the transaction hash"
          : "re-run with --confirm to send this payment",
      });
      return;
    }

    case "ledger": {
      const ledger = Ledger.open(config.ledgerPath);
      const policy = existsSync(config.policyPath) ? readPolicyFile(config.policyPath) : undefined;
      const rows = ledger.all();
      json({
        path: config.ledgerPath,
        entries: rows,
        spent_today: formatUsd(ledger.spentToday()),
        daily_cap: policy === undefined ? null : formatUsd(policy.per_day_usd),
        summary: policy === undefined ? null : spendSummary(policy, ledger),
      });
      return;
    }

    case undefined:
    case "help":
    case "--help": {
      process.stdout.write(
        [
          "x402shop — buy from x402.website with a capped hot wallet",
          "",
          "  wallet new [--write]   create a wallet; --write puts the key in .env (mode 600)",
          "  wallet show            address, USDC and ETH balances",
          "  wallet check           is it funded enough to pay once?",
          "  listings               the public directory",
          "  inspect <listingId>    the real 402 terms, both amount readings, the caps",
          "  buy <listingId>        dry run: price, payee, verdict. Nothing is sent",
          "  buy <listingId> --confirm   send it",
          "  ledger                 attempts, states, today's spend",
          "",
          "Env: X402_AGENT_KEY, X402_PRIVATE_KEY, BASE_RPC_URL, X402_POLICY, X402_LEDGER",
        ].join("\n") + "\n",
      );
      return;
    }

    default:
      fail(`unknown command: ${command}. Try: x402shop help`);
  }
};

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  fail(message);
});
