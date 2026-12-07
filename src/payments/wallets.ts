import { CHAINS, EVM_HASH, type AssetInfo, type ChainInfo } from "./chains";

/**
 * Talks to the wallet the person already has. Quanto never sees keys: the wallet shows the
 * transaction, the person approves it there, and the wallet broadcasts it.
 */
export type EvmWallet = {
  kind: "evm";
  id: string;
  name: string;
  icon: string;
  provider: Eip1193;
};
export type SolWallet = {
  kind: "sol";
  id: string;
  name: string;
  icon: string;
  wallet: any;
};
export type Wallet = EvmWallet | SolWallet;
type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<any> };

// ---- EVM: EIP-6963 discovery (several wallets can coexist), window.ethereum as a fallback.
const evmFound = new Map<string, EvmWallet>();
let evmListening = false;
export async function evmWallets(): Promise<EvmWallet[]> {
  if (!evmListening) {
    evmListening = true;
    window.addEventListener("eip6963:announceProvider", (e: any) => {
      const d = e?.detail;
      if (!d?.provider?.request || typeof d.info?.uuid !== "string") return;
      evmFound.set(d.info.uuid, {
        kind: "evm",
        id: d.info.uuid,
        name: String(d.info.name || "Wallet").slice(0, 40),
        icon: /^data:image\//.test(d.info.icon) ? d.info.icon : "",
        provider: d.provider,
      });
    });
  }
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => setTimeout(r, 300));
  const list = [...evmFound.values()];
  const injected = (window as any).ethereum;
  if (!list.length && injected?.request)
    list.push({ kind: "evm", id: "injected", name: "Browser wallet", icon: "", provider: injected });
  return list;
}

// ---- Solana: Wallet Standard (Phantom, Solflare, Backpack and others register this way).
const solFound = new Map<string, SolWallet>();
let solListening = false;
const usable = (w: any) =>
  Array.isArray(w?.chains) &&
  w.chains.includes("solana:mainnet") &&
  w.features?.["standard:connect"] &&
  w.features?.["solana:signAndSendTransaction"];
export async function solWallets(): Promise<SolWallet[]> {
  if (!solListening) {
    solListening = true;
    const api = Object.freeze({
      register: (...ws: any[]) => {
        for (const w of ws)
          if (usable(w))
            solFound.set(String(w.name), {
              kind: "sol",
              id: String(w.name),
              name: String(w.name).slice(0, 40),
              icon: /^data:image\//.test(w.icon) ? w.icon : "",
              wallet: w,
            });
        return () => {};
      },
    });
    window.addEventListener("wallet-standard:register-wallet", (e: any) => {
      try {
        e.detail?.(api);
      } catch {}
    });
    try {
      window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 300));
  return [...solFound.values()];
}

const code = (e: any): number | undefined =>
  e?.code ?? e?.data?.originalError?.code ?? e?.cause?.code;
export function walletError(e: unknown): string {
  const c = code(e);
  if (c === 4001 || /reject|denied|cancel/i.test(String((e as Error)?.message)))
    return "You cancelled in your wallet. Nothing was sent.";
  return ((e as Error)?.message || "Wallet error.").slice(0, 200);
}

export async function evmAccount(w: EvmWallet): Promise<string> {
  const [a] = await w.provider.request({ method: "eth_requestAccounts" });
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw Error("Your wallet didn't share an address.");
  return a;
}
/** Moves the wallet to the right network (adding it if needed) and checks that it did. */
export async function ensureChain(w: EvmWallet, chain: ChainInfo) {
  const want = "0x" + chain.chainId!.toString(16);
  const now = async () => BigInt(await w.provider.request({ method: "eth_chainId" }));
  if ((await now()) === BigInt(want)) return;
  try {
    await w.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
  } catch (e) {
    if (code(e) !== 4902 || !chain.walletRpc) throw e;
    const native = chain.assets.find((a) => !a.token)!;
    await w.provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: want,
          chainName: chain.name,
          nativeCurrency: { name: native.symbol, symbol: native.symbol, decimals: 18 },
          rpcUrls: [chain.walletRpc],
          blockExplorerUrls: [new URL(chain.explorerTx("x")).origin],
        },
      ],
    });
    await w.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
  }
  if ((await now()) !== BigInt(want))
    throw Error(`Switch your wallet to ${chain.name} and try again.`);
}
const word = (hex: string) => hex.toLowerCase().replace(/^0x/, "").padStart(64, "0");
export async function sendEvm(
  w: EvmWallet,
  chain: ChainInfo,
  asset: AssetInfo,
  to: string,
  units: bigint,
  /** 16-byte sender tag (hex) appended to the calldata; see payTag. */
  tag = "",
): Promise<{ from: string; tx: string }> {
  const from = await evmAccount(w);
  await ensureChain(w, chain);
  // A plain transfer to a contract wallet could reject extra data, so tag only plain accounts.
  let tagNative = !!tag;
  if (tagNative && !asset.token)
    try {
      const code = await w.provider.request({ method: "eth_getCode", params: [to, "latest"] });
      tagNative = code === "0x" || code === "0x0";
    } catch {
      tagNative = false;
    }
  const tx = asset.token
    ? { from, to: asset.token, data: "0xa9059cbb" + word(to) + word(units.toString(16)) + tag }
    : {
        from,
        to,
        value: "0x" + units.toString(16),
        ...(tagNative ? { data: "0x" + tag } : {}),
      };
  const hash = await w.provider.request({ method: "eth_sendTransaction", params: [tx] });
  if (typeof hash !== "string" || !EVM_HASH.test(hash))
    throw Error("Your wallet didn't return a transaction id.");
  return { from, tx: hash };
}

export async function solAccount(w: SolWallet): Promise<{ address: string; account: any }> {
  const { accounts } = await w.wallet.features["standard:connect"].connect();
  const account = accounts?.find((a: any) => a?.chains?.includes?.("solana:mainnet")) ?? accounts?.[0];
  if (!account || typeof account.address !== "string") throw Error("Your wallet didn't share an address.");
  return { address: account.address, account };
}
export async function sendSol(
  w: SolWallet,
  asset: AssetInfo,
  to: string,
  units: bigint,
  memo: string,
  blockhash: () => Promise<string>,
): Promise<{ from: string; tx: string }> {
  const { transferTx, sigText } = await import("./solana");
  const { address, account } = await solAccount(w);
  const transaction = await transferTx({
    from: address,
    to,
    units,
    memo,
    blockhash: await blockhash(),
    mint: asset.token,
    decimals: asset.decimals,
  });
  const [out] = await w.wallet.features["solana:signAndSendTransaction"].signAndSendTransaction({
    account,
    chain: "solana:mainnet",
    transaction,
  });
  const sig = out?.signature;
  if (!(sig instanceof Uint8Array) || sig.length !== 64)
    throw Error("Your wallet didn't return a transaction id.");
  return { from: address, tx: sigText(sig) };
}

/** On phones without a wallet in the browser: open Quanto inside the wallet app's browser. */
export const mobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
export const openIn = {
  metamask: () => "https://metamask.app.link/dapp/" + location.host + location.pathname,
  phantom: () =>
    "https://phantom.app/ul/browse/" +
    encodeURIComponent(location.href) +
    "?ref=" +
    encodeURIComponent(location.origin),
};
/** WalletConnect would also reach phone wallets, but needs a project id from Reown (not set up). */
export const walletConnectId = (import.meta as any).env?.VITE_WALLETCONNECT_PROJECT_ID as string | undefined;
export const explorer = (chain: keyof typeof CHAINS, tx: string) => CHAINS[chain].explorerTx(tx);
