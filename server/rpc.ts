import type express from "express";

/**
 * Read-only chain lookups for in-chat payments. The web app may only talk to its own origin
 * (CSP connect-src 'self'), so it asks the relay, which forwards a small allowlist of
 * JSON-RPC reads to public nodes. No keys, no signing, no transaction submission.
 */
export const rpcActions = ["chain-rpc"];

const DEFAULTS: Record<string, string> = {
  eth: "https://ethereum-rpc.publicnode.com",
  base: "https://mainnet.base.org",
  bnb: "https://bsc-rpc.publicnode.com",
  rh: "https://rpc.mainnet.chain.robinhood.com",
  sol: "https://solana-rpc.publicnode.com",
};
const SOL = new Set(["sol"]);
const upstream = (chain: string) => {
  const url = process.env["QUANTO_RPC_" + chain.toUpperCase()] || DEFAULTS[chain];
  // Plain http only for a local test node.
  return /^https:\/\//.test(url) || /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url) ? url : "";
};

const HASH = /^0x[0-9a-fA-F]{64}$/,
  B58 = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;
const plain = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const only = (o: Record<string, unknown>, allowed: Record<string, (v: unknown) => boolean>) =>
  Object.entries(o).every(([k, v]) => Object.hasOwn(allowed, k) && allowed[k](v));
const commitment = (v: unknown) => v === "confirmed" || v === "finalized";

/** Exact parameter shapes per allowed method; anything else is refused. */
const EVM: Record<string, (p: unknown[]) => boolean> = {
  eth_chainId: (p) => p.length === 0,
  eth_blockNumber: (p) => p.length === 0,
  eth_getTransactionByHash: (p) => p.length === 1 && typeof p[0] === "string" && HASH.test(p[0]),
  eth_getTransactionReceipt: (p) => p.length === 1 && typeof p[0] === "string" && HASH.test(p[0]),
};
const SOLANA: Record<string, (p: unknown[]) => boolean> = {
  getLatestBlockhash: (p) =>
    p.length === 0 || (p.length === 1 && plain(p[0]) && only(p[0], { commitment })),
  getAccountInfo: (p) =>
    p.length === 2 &&
    typeof p[0] === "string" &&
    B58.test(p[0]) &&
    plain(p[1]) &&
    only(p[1], {
      encoding: (v) => v === "jsonParsed" || v === "base64",
      commitment,
    }),
  getSignatureStatuses: (p) =>
    p.length >= 1 &&
    p.length <= 2 &&
    Array.isArray(p[0]) &&
    p[0].length >= 1 &&
    p[0].length <= 10 &&
    p[0].every((s) => typeof s === "string" && B58.test(s)) &&
    (p.length === 1 || (plain(p[1]) && only(p[1], { searchTransactionHistory: (v) => typeof v === "boolean" }))),
  getTransaction: (p) =>
    p.length === 2 &&
    typeof p[0] === "string" &&
    B58.test(p[0]) &&
    plain(p[1]) &&
    only(p[1], {
      encoding: (v) => v === "jsonParsed",
      maxSupportedTransactionVersion: (v) => v === 0,
      commitment,
    }),
};
const MAX_BYTES = 512 * 1024;

export async function chainRpc(
  b: { id: string; data: unknown },
  res: express.Response,
  budget: (bucket: string, limit: number, window?: number) => { allowed: boolean; retry: number },
  ip = "",
) {
  const d = b.data as { chain?: unknown; method?: unknown; params?: unknown };
  const chain = typeof d?.chain === "string" ? d.chain : "";
  if (!Object.hasOwn(DEFAULTS, chain))
    return res.status(400).json({ error: "Unsupported chain." });
  const table = SOL.has(chain) ? SOLANA : EVM;
  const params = d.params === undefined ? [] : d.params;
  if (
    typeof d.method !== "string" ||
    !Object.hasOwn(table, d.method) ||
    !Array.isArray(params) ||
    !table[d.method](params)
  )
    return res.status(400).json({ error: "That chain request isn't allowed." });
  // Protects the shared public nodes. The caller applies the per-account limit; the per-address
  // limit keeps one address (with any number of identities) well below the relay-wide one.
  if (ip) {
    const mine = budget(
      "chain-rpc-ip:" + ip,
      Number(process.env.QUANTO_RPC_PER_IP_MINUTE) || 300,
    );
    if (!mine.allowed) {
      res.setHeader("Retry-After", mine.retry);
      return res.status(429).json({ error: "Too many chain lookups. Try again shortly." });
    }
  }
  const all = budget("chain-rpc:all", Number(process.env.QUANTO_RPC_PER_MINUTE) || 3000);
  if (!all.allowed) {
    res.setHeader("Retry-After", all.retry);
    return res.status(429).json({ error: "Chain lookups are busy. Try again shortly." });
  }
  const url = upstream(chain);
  if (!url) return res.status(503).json({ error: "This chain is not configured." });
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: d.method, params }),
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    const reader = r.body?.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    if (reader)
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) {
          await reader.cancel().catch(() => {});
          return res.status(502).json({ error: "Chain response too large." });
        }
        parts.push(value);
      }
    const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
      result?: unknown;
      error?: { message?: unknown };
    };
    if (!r.ok || body.error)
      return res.status(502).json({
        error: "Chain node error: " + String(body.error?.message ?? r.status).slice(0, 120),
      });
    return res.json({ result: body.result ?? null });
  } catch {
    return res.status(502).json({ error: "Chain node unreachable. Try again shortly." });
  }
}
