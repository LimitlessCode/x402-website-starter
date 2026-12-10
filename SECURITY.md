# Security

This repository holds a private key and spends money, so a report about either is welcome and should
not be public.

**Report privately** with the repository's Security tab → *Report a vulnerability* (GitHub Security
Advisories). Do not open a public issue for anything involving a key, a payment that could be
redirected, or a way to exceed a policy cap.

Useful in a report:

- what the client did that the policy should have prevented,
- the listing, the challenge body, and the ledger rows involved (the hash is fine to share; the
  private key and `.env` are not),
- whether any funds moved.

## Scoped in

- a payment sent without passing `policy.ts`,
- an amount, payee, chain or token taken from anything other than the challenge,
- a nonce paid twice, or a spend counted twice,
- a private key reaching the ledger, an error message, a log line, a request body, or a URL,
- a challenge crafted so the client sends to an address it was not asked to pay.

## Out of scope

- the x402.website service itself — report that to its operators,
- viem or Node.js vulnerabilities (upstream; Dependabot tracks them here),
- anything that requires the `.env` contents, since that is a compromised key rather than a bug.

## What this client never does

It never asks for a seed phrase, never transmits the private key anywhere, and has no telemetry.
