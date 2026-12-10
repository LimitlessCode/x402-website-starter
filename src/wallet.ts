/**
 * A wallet with a cap on it.
 *
 * The wallet this repo creates is a **hot wallet**: the key sits in `.env` in plain text, because an
 * agent that needs a passphrase to pay is an agent that cannot pay unattended. Fund it like a
 * prepaid card — a dollar or two of USDC and a little ETH for gas — and not like a savings account.
 */

import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { createPublicClient, formatEther, formatUnits, http, isAddress, type Address } from "viem";
import { base } from "viem/chains";
import { USDC_BASE, USDC_DECIMALS, ERC20_TRANSFER_ABI } from "./config.js";

export interface NewWallet {
  address: Address;
  privateKey: `0x${string}`;
}

export function newWallet(): NewWallet {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  return { address: account.address, privateKey };
}

/** Build the paying account, or explain exactly what is missing. */
export function accountFrom(privateKey: string | undefined): PrivateKeyAccount {
  if (privateKey === undefined || privateKey === "" || privateKey === "0x") {
    throw new Error("X402_PRIVATE_KEY is not set. Run: npm run wallet:new");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("X402_PRIVATE_KEY must be 32 bytes of hex, 0x-prefixed. Refusing to guess at a key.");
  }
  return privateKeyToAccount(privateKey as `0x${string}`);
}

export interface WalletStatus {
  address: Address;
  eth: string;
  usdc: string;
  /** USDC in 6-decimal units. The string above is for humans; this is the value to compare. */
  usdcRaw: bigint;
  /** True when the wallet holds at least `needed` USDC. */
  canAfford: boolean;
}

export async function walletStatus(
  rpcUrl: string,
  address: Address,
  neededUsd?: bigint,
): Promise<WalletStatus> {
  const client = createPublicClient({ chain: base, transport: http(rpcUrl) });
  const [wei, units] = await Promise.all([
    client.getBalance({ address }),
    client.readContract({
      address: USDC_BASE,
      abi: ERC20_TRANSFER_ABI,
      functionName: "balanceOf",
      args: [address],
    }) as Promise<bigint>,
  ]);
  return {
    address,
    eth: formatEther(wei),
    usdc: formatUnits(units, USDC_DECIMALS),
    usdcRaw: units,
    canAfford: neededUsd === undefined ? units > 0n : units >= neededUsd,
  };
}

export function isHexAddress(value: string): boolean {
  return isAddress(value, { strict: false });
}
