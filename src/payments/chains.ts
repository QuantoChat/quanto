/**
 * Chains and assets Quanto can send in chats. Every contract/mint address, decimals value and
 * chain id below was checked against the chain itself over RPC on 2026-12-06.
 */
export type ChainId = "eth" | "base" | "sol" | "rh" | "bnb";
export type Asset = "ETH" | "USDC" | "SOL" | "BNB" | "USDT";
export type Family = "evm" | "sol";
export type AssetInfo = {
  symbol: Asset;
  decimals: number;
  /** ERC-20 contract or SPL mint; absent for the chain's native coin. */
  token?: string;
};
export type ChainInfo = {
  id: ChainId;
  name: string;
  family: Family;
  /** EVM chain id (decimal); absent for Solana. */
  chainId?: number;
  native: Asset;
  assets: AssetInfo[];
  explorerTx: (hash: string) => string;
  /** Public RPC offered to wallets when they need to add the network. */
  walletRpc?: string;
  /** How long an unseen transaction is still treated as "in flight". */
  graceMs: number;
  /** Delay between status checks while pending. */
  pollMs: number;
};

export const CHAINS: Record<ChainId, ChainInfo> = {
  eth: {
    id: "eth",
    name: "Ethereum",
    family: "evm",
    chainId: 1,
    native: "ETH",
    assets: [
      { symbol: "ETH", decimals: 18 },
      {
        symbol: "USDC",
        decimals: 6,
        token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      },
    ],
    explorerTx: (h) => "https://etherscan.io/tx/" + h,
    walletRpc: "https://ethereum-rpc.publicnode.com",
    graceMs: 20 * 60_000,
    pollMs: 6000,
  },
  base: {
    id: "base",
    name: "Base",
    family: "evm",
    chainId: 8453,
    native: "ETH",
    assets: [
      { symbol: "ETH", decimals: 18 },
      {
        symbol: "USDC",
        decimals: 6,
        token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
    ],
    explorerTx: (h) => "https://basescan.org/tx/" + h,
    walletRpc: "https://mainnet.base.org",
    graceMs: 15 * 60_000,
    pollMs: 3000,
  },
  sol: {
    id: "sol",
    name: "Solana",
    family: "sol",
    native: "SOL",
    assets: [
      { symbol: "SOL", decimals: 9 },
      {
        symbol: "USDC",
        decimals: 6,
        token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      },
    ],
    explorerTx: (h) => "https://solscan.io/tx/" + h,
    graceMs: 5 * 60_000,
    pollMs: 3000,
  },
  rh: {
    id: "rh",
    name: "Robinhood Chain",
    family: "evm",
    chainId: 4663,
    native: "ETH",
    assets: [{ symbol: "ETH", decimals: 18 }],
    explorerTx: (h) => "https://robinhoodchain.blockscout.com/tx/" + h,
    walletRpc: "https://rpc.mainnet.chain.robinhood.com",
    graceMs: 15 * 60_000,
    pollMs: 3000,
  },
  bnb: {
    id: "bnb",
    name: "BNB Chain",
    family: "evm",
    chainId: 56,
    native: "BNB",
    assets: [
      { symbol: "BNB", decimals: 18 },
      {
        symbol: "USDT",
        decimals: 18,
        token: "0x55d398326f99059fF775485246999027B3197955",
      },
    ],
    explorerTx: (h) => "https://bscscan.com/tx/" + h,
    walletRpc: "https://bsc-dataseed.bnbchain.org",
    graceMs: 15 * 60_000,
    pollMs: 3000,
  },
};
export const CHAIN_IDS = Object.keys(CHAINS) as ChainId[];
export const assetOf = (chain: ChainId, asset: Asset) =>
  CHAINS[chain]?.assets.find((a) => a.symbol === asset);

export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const EVM_HASH = /^0x[0-9a-fA-F]{64}$/;
export const SOL_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
export const AMOUNT = /^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$/;
export const isAddress = (chain: ChainId, s: unknown): s is string =>
  typeof s === "string" &&
  (CHAINS[chain]?.family === "sol" ? SOL_ADDRESS : EVM_ADDRESS).test(s);

/** Decimal string -> integer base units. Rejects more decimals than the asset has. */
export function toUnits(amount: string, decimals: number): bigint {
  if (!AMOUNT.test(amount)) throw Error("Enter an amount like 0.05.");
  const [whole, frac = ""] = amount.split(".");
  if (frac.length > decimals)
    throw Error(`This asset has at most ${decimals} decimal places.`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}
/** Integer base units -> shortest decimal string. */
export function fromUnits(units: bigint, decimals: number): string {
  const s = units.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals),
    frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? whole + "." + frac : whole;
}
export const short = (a: string) =>
  a.length > 14 ? a.slice(0, 6) + "…" + a.slice(-4) : a;
