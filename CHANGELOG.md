# Changelog

## 0.1.0 — unreleased

First version: a buyer-side starter for x402.website.

### Added

- `wallet new` generates a hot wallet, writes `.env` at mode 600, and prints the address, the USDC
  contract and the funding instructions. `wallet show` and `wallet check` read live balances from
  Base (`usdc` and `eth`), and `check` says whether the wallet could complete one payment.
- `listings` and `inspect` read the public directory and listing detail, then — with an agent key —
  the real `402` terms, both readings of the amount, the caps, and the policy verdict. Both spend
  nothing.
- `buy` runs the purchase as a dry run by default and sends only with `--confirm`:
  listing → terms → amount → policy → ledger row → transfer → receipt → proof.
- `src/policy.ts`: per-payment and per-day caps, an optional payee allowlist, and a refusal that
  states the reason in dollars. Unknown policy keys are an error rather than a silent no-op.
- `src/ledger.ts`: append-only JSONL keyed by `(site, nonce)`, written before the transfer, counted
  once per nonce, with a retry allowed only when nothing was broadcast.
- `src/agent-tool.ts`: the three operations as LLM tool definitions whose buy tool cannot express an
  amount, an address, a chain or a token.
- `docs/STATUS.md`: what is verified against the live site, what is covered by tests, and the five
  facts a first successful purchase must record.

### Fixed before the first release

- `.gitignore` had `ledger*`, which swallowed `src/ledger.ts` and `tests/ledger.test.ts`: the first
  commit shipped a tree that could not build. Anchored to `/ledger*`.
- A stale lockfile made `npm ci` fail on a clean clone.
- `neverSent()` returned false after a failure that never reached the chain, so a purchase that ran
  out of gas permanently blocked its own nonce. Retries are now allowed exactly when no transaction
  hash exists.
- `wallet check` converted the USDC balance through a float to compare it. It compares integer units.
- `wallet new --write` overwrote `.env` wholesale, discarding a configured agent key. It now keeps
  it and refuses to overwrite a wallet that has a key.
- `pickAccept` chose the first offer on the right chain without checking the token, so a challenge
  listing USDT and USDC on Base was refused instead of paid in USDC.
- Terms with less than 30 seconds left are abandoned instead of paid.
- `vitest` 3.x carried a critical advisory (prototype pollution to RCE in `tinypool`); upgraded, and
  `npm audit` is clean.
