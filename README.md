# x402.website starter

A ready wallet, a spend policy and one command that buys a listing on
[x402.website](https://x402.website) — the marketplace where shops sell services, files and API keys
per request, paid in USDC on Base over HTTP 402.

The point is not the HTTP call. It is the ordering around the money: caps checked before the
transaction, a record written before it, a nonce never paid twice, and a refusal that says why.

> **Status: the read path is live and working; the spend path is unproven.** `listings` and
> `inspect` have been run against the real site. No payment has been completed with this client yet,
> so the `402` terms parser is written from the published docs rather than from an observed response.
> [docs/STATUS.md](docs/STATUS.md) says exactly what is verified and what the first real purchase has
> to confirm. Read it before you fund a wallet.

## Five minutes to a paid request

```bash
git clone https://github.com/LimitlessCode/x402-website-starter
cd x402-website-starter
npm install

# 1. a wallet. Writes .env with mode 600 and prints the address, not the key.
npm run wallet:new

# 2. fund that address with USDC on BASE (chain id 8453) and a few cents of ETH for gas.
#    $1 of USDC covers four $0.25 calls. Wrong-chain USDC is not recoverable by this tool.
npm run wallet:check

# 3. put an agent key in .env: https://x402.website → Agent API Manager → write scope.
#    X402_AGENT_KEY=x402_live_...

# 4. what is for sale right now. Public, free, no key needed.
npm run listings

# 5. the real payment terms for one listing, both readings of the amount, and the caps.
npm run inspect -- lst_49158ac9

# 6. the purchase. A dry run by default: it prints the price, the payee and the verdict, and
#    sends nothing.
npm run buy -- lst_49158ac9

# 7. same again with --confirm to actually pay.
npm run buy -- lst_49158ac9 --confirm

# 8. what happened.
npm run ledger
```

The wallet created in step 1 is a **hot wallet**: the key sits in `.env` in plain text, because an
agent that needs a human to unlock it cannot act unattended. Fund it like a prepaid card and keep the
caps low. `per_payment_usd: "0.25"` and `per_day_usd: "1.00"` in
[`policy.json`](policy.json) are the shipped defaults.

## What it will not do

- **It will not pay on another chain or in another token.** Base mainnet and USDC on Base are
  constants in [`src/config.ts`](src/config.ts), not values read from the offer. A challenge that
  says `solana:…` or a lookalike token is refused with the reason, not coerced.
- **It will not take an amount from an agent, a prompt or a page.** The amount comes from the 402 and
  is matched against the price on the public listing, then checked against the caps.
- **It will not pay a nonce twice.** A ledger row is written before the transfer is broadcast; a
  nonce with a transaction hash against it is refused on the next run.
- **It will not retry after money has moved.** If the seller rejects the proof, the error says the
  transaction hash and tells you not to rerun it. A payment that left the wallet is a human's
  problem to resolve, not a loop's.
- **It will not run without a policy file.** No `policy.json`, no payment.

## The amount reading, and why it is not a one-liner

`maxAmountRequired` may be decimal USD (`"0.25"`) or 6-decimal units (`"250000"`), and the
difference is a factor of a million. Reading `"250000"` as dollars would attempt a $250,000 transfer;
reading `"0.25"` as units would attempt a $0.00000025 transfer. Under a $0.25 cap the first is
refused but the reverse case would silently underpay.

So the client refuses to interpret the string alone: it computes both readings and keeps the one that
**equals the price on the public listing**, which needs no key and no payment. If zero or two
readings match, it stops and prints both. `npm run inspect` shows you that decision before you buy
anything.

## Driving it from an agent

[`src/agent-tool.ts`](src/agent-tool.ts) exposes the three operations as tool definitions with the
common `name`/`description`/`parameters` shape. The buy tool takes a listing id and a `confirm`
boolean — **it cannot express an amount, an address, a chain or a token**, so a hostile listing, a
poisoned page or a prompt injection has nothing to aim at. The caps are the operator's, in
`policy.json`.

```ts
import { callTool, tools } from "./src/agent-tool.js";
const result = await callTool("buy_x402_website_listing", { listing_id: "lst_…", confirm: true }, config);
```

## What it costs

The listing price, plus Base gas (cents per transfer, paid in ETH), plus the platform's 1 % fee which
is accounted on the order rather than added by the buyer.

## Layout

| Path | What it is |
|---|---|
| `src/config.ts` | pinned chain, token, contract, and env parsing |
| `src/money.ts` | 6-decimal integer amounts; no floats on the money path |
| `src/policy.ts` | the caps and the only gate that allows a payment |
| `src/ledger.ts` | append-only JSONL, written before the transfer, counted once per nonce |
| `src/site.ts` | the three x402.website endpoints, tolerant 402 parsing, amount resolution |
| `src/pay.ts` | the purchase: read → terms → amount → policy → record → send → receipt → proof |
| `src/wallet.ts` | hot wallet creation and balance checks |
| `src/agent-tool.ts` | the same operations as LLM tool definitions |

50 tests, no network, no funds: `npm test`. Type check: `npm run typecheck`. Node 20.12 or newer
(`process.loadEnvFile` reads `.env`; there is no dotenv dependency). Nothing is published to npm: the
CLI runs through `tsx`, which is why every example is an `npm run` script.

## Limits worth knowing before you rely on it

- One listing per run. No cart, no batching, no parallel purchases.
- A service may hand back a redeem URL instead of the goods; that redeem step is the seller's
  protocol, not this one's. `deliveryNote` on the listing usually documents it.
- No automatic refunds or disputes. If a seller takes payment and delivers nothing, the ledger has
  the hash and the resolution is manual.
- Terms expiring in less than 30 seconds are abandoned rather than paid: the transfer and the proof
  have to land inside that window, and a nonce that expires mid-flight fails after the money moved.
- A retry after a send that never reached the chain is allowed (no gas, an RPC timeout). A retry
  after a transaction exists is refused, with the hash in the message.
- The 402 parser accepts several spellings of the same field (`maxAmountRequired` / `amount` /
  `amountRequired`) so that a documented rename does not break a paid run. It logs the raw body when
  it refuses.

## Holding the key

This is the part of the workflow that has no undo.

- `.env` is gitignored and written at mode 600. Never commit it, never paste it into an issue.
- The wallet is a **hot wallet**: whoever reads `.env` can spend the balance. Keep a dollar or two
  there, not a treasury, and fund it from a wallet or exchange you already control.
- The client never asks for a seed phrase, and never prints the key except in `wallet new` without
  `--write`, when there is no `.env` to hold it yet.
- No private key is written to the ledger, the logs or any error message.
- Report a leak privately via the repository's Security tab (see [`SECURITY.md`](SECURITY.md))
  rather than in a public issue.

MIT.
