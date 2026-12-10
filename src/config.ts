/**
 * Everything this repo considers fixed, stated once.
 *
 * Base mainnet and USDC on Base are pinned as constants rather than read from the challenge. A
 * server that could talk the client onto another chain or another token would be a server that can
 * spend your balance, so the client refuses anything that does not match these.
 */

export const BASE_CHAIN_ID = 8453;
export const BASE_NETWORK = "eip155:8453";

/** USDC on Base. Checksummed. */
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;

export const USDC_DECIMALS = 6;

/** The `network` field a challenge may use for Base, and the only ones accepted. */
export const ACCEPTED_NETWORKS = [BASE_NETWORK, "base"] as const;

/** The `currency` field a challenge may use for USDC, and the only ones accepted. */
export const ACCEPTED_CURRENCIES = ["USDC", USDC_BASE.toLowerCase()] as const;

export const ERC20_TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export interface Config {
  site: string;
  agentKey: string | undefined;
  privateKey: `0x${string}` | undefined;
  rpcUrl: string;
  policyPath: string;
  ledgerPath: string;
}

/**
 * Load `.env` if there is one.
 *
 * Node 20.6+ ships this, so the repo needs no dotenv dependency. A missing file is fine; an
 * unreadable one is not, because silently ignoring a key file is how a run ends up using the wrong
 * wallet.
 */
export function loadDotEnv(path = ".env"): void {
  try {
    process.loadEnvFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

/** True when a key is present and is not the placeholder shipped in `.env.example`. */
export function hasAgentKey(config: Config): boolean {
  return config.agentKey !== undefined && !/replace|changeme|example/i.test(config.agentKey);
}

export function requireAgentKey(config: Config): string {
  if (config.agentKey === undefined) {
    throw new Error(
      "X402_AGENT_KEY is not set. Create a key at https://x402.website (Agent API Manager) with the write scope.",
    );
  }
  if (/replace|changeme|example/i.test(config.agentKey)) {
    throw new Error(
      `X402_AGENT_KEY is still the placeholder from .env.example (${config.agentKey.slice(0, 16)}…). ` +
        "Paste the real key from https://x402.website (Agent API Manager, write scope).",
    );
  }
  return config.agentKey;
}

export function loadConfig(): Config {
  loadDotEnv();
  return {
    site: (env("X402_SITE") ?? "https://x402.website").replace(/\/+$/, ""),
    agentKey: env("X402_AGENT_KEY"),
    privateKey: env("X402_PRIVATE_KEY") as `0x${string}` | undefined,
    rpcUrl: env("BASE_RPC_URL") ?? "https://mainnet.base.org",
    policyPath: env("X402_POLICY") ?? "./policy.json",
    ledgerPath: env("X402_LEDGER") ?? "./ledger.jsonl",
  };
}
