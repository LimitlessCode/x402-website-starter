# What is verified, and what is not

This file exists because a client that pays real money should not describe itself more confidently
than its evidence. Nothing here is aspirational; each line is one of "run against the real thing",
"covered by a test", or "written from the docs and not yet seen".

## Verified against the live site (`https://x402.website`)

| Thing | Evidence |
|---|---|
| `GET /api/v2/market/listings` | returns the real directory; `npm run listings` prints two live shops |
| `GET /api/v2/market/listing/<id>` | returns price, seller handle, `deliveryNote`; parsed into `Listing` |
| `POST /api/v1/agent/market/purchase` without a key | `401 {"error":"Invalid or inactive Agent API Key"}` — handled with a message that says where to get one |
| Base RPC (`https://mainnet.base.org`) | `npm run wallet:check` reads ETH and USDC balances for a generated address |
| Every endpoint above with no payment | the client spends nothing on any read path |

## Verified by test (no network)

| Thing | Where |
|---|---|
| amounts are integers, 6 decimals, no rounding | `tests/money.test.ts` |
| caps: per-payment, per-day, allowlist, chain, token | `tests/policy.test.ts` |
| a policy with an unknown key is rejected, not ignored | `tests/policy.test.ts` |
| the ledger refuses a repeated nonce | `tests/ledger.test.ts` |
| spend counts once per nonce, not once per state change | `tests/ledger.test.ts` |
| an `intent` row is on disk **before** the transfer is broadcast | `tests/pay.test.ts` |
| a refusal sends nothing | `tests/pay.test.ts` |
| a rejected proof does not trigger a retry | `tests/pay.test.ts` |
| the amount reading is resolved against the public price | `tests/site.test.ts` |
| a retry is allowed when nothing was broadcast, refused when a hash exists | `tests/ledger.test.ts`, `tests/pay.test.ts` |
| spend is counted once across a retry, and once across four state changes | `tests/ledger.test.ts` |
| terms expiring within 30 s are abandoned before any send | `tests/pay.test.ts` |
| the USDC offer is chosen when a challenge also lists USDT on Base | `tests/pay.test.ts` |

## Not verified: the 402 body

**The purchase challenge has never been observed.** Producing it needs an agent key, and no key was
available while this was written, so `parseAccepts()` is written from the published docs:

```json
{"code":"payment_required","accepts":[{scheme,network,currency,
  maxAmountRequired,payTo,nonce,expiresAt}]}
```

This is the exact class of gap that has already caused a bug in the sibling project: a payload that
matched the author's reading of the spec and not the server's parser. It is contained here by three
choices rather than by optimism:

1. The parser keeps the raw body and prints it whenever it cannot read an offer.
2. `inspect --pretty` prints the raw 402 before any money is spent, so the first real challenge is
   compared against this file by eye.
3. Unknown fields are ignored, several spellings of the same field are accepted, and a missing
   `payTo`/`nonce`/amount drops the offer rather than substituting a default.

## The gate: what a first successful purchase must record

Do not call this client "working" until all five are true, and update this file with the transaction
hash when they are:

1. a real `402` decoded, with the raw body pasted below for comparison,
2. `inspect` resolving the amount to the listing price without ambiguity,
3. a USDC transfer broadcast from the generated wallet and confirmed on Base,
4. the proof accepted (`201`) and a `deliverable` or order token returned,
5. the ledger row reaching `proved`, with a hash that can be looked up on basescan.

```
first confirmed purchase: (not yet)
listing:                  (not yet)
tx hash:                  (not yet)
```

## Also unverified, and cheaper to accept than to fix

- **`amountUsd` in the proof** is sent as the decimal string of the amount that was resolved. The
  docs say the field is `amountUsd`; whether the server compares it as a string, a number, or not at
  all is unknown. A mismatch shows up as a `402` on the proof call, which this client treats as a hard
  stop rather than a retry.
- **The nonce lifecycle.** A nonce is assumed single-use per order, and a retry is permitted only
  when no transaction hash exists for it. If the site issues a fresh nonce per challenge instead,
  that is harmless: the ledger groups by nonce, so each attempt is separate either way.
- **Gas price on Base.** Not estimated or capped by this client: viem fills it and the node's estimate
  is used. A spike costs cents, not dollars, at these amounts, but nothing here guards against it.
- **Service delivery.** Some listings deliver a redeem flow on the seller's own domain. That step is
  out of scope; the client returns whatever the `201` carried.
