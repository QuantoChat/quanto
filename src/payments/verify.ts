import { CHAINS, assetOf, fromUnits, toUnits } from "./chains";
import type { Pay } from "./types";

/** Reads one chain through the relay (JSON-RPC method + params -> result). */
export type Rpc = (method: string, params: unknown[]) => Promise<any>;
export type PayState =
  | "pending"
  | "confirmed"
  | "failed"
  | "mismatch"
  | "notfound"
  | "unverified"
  | "error";
export type Status = { state: PayState; detail: string };
export const FINAL: PayState[] = ["confirmed", "failed", "mismatch", "notfound", "unverified"];

/** Who the chat message says paid whom: Quanto ids, plus the sender's signed linked wallet. */
export type Bind = { from: string; to: string; wallet?: string };
/**
 * The tag a Quanto payment writes into its transaction (EVM calldata / Solana memo).
 * It is derived from the sender, the recipient and the claim's random nonce, so nobody
 * else can claim that transaction as their own payment.
 */
export async function payTag(from: string, to: string, nonce: string) {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`quanto.pay.v2|${from}|${to}|${nonce}`),
  );
  return [...new Uint8Array(d).slice(0, 16)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
const UNPROVEN: Status = {
  state: "unverified",
  detail:
    "The transfer is real, but nothing ties it to this person. It could be someone else's payment.",
};

const TRANSFER =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topicAddr = (a: string) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");
const same = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * Checks a "sent" claim against the chain. Never trusts the sender: the transaction must exist,
 * succeed, come from the claimed payer and move exactly the claimed amount to the recipient.
 */
export async function verifyPayment(
  p: Pay,
  rpc: Rpc,
  sentAt: number,
  now = Date.now(),
  /** When given, "confirmed" also requires proof that the chat's sender made the payment. */
  bind?: Bind,
): Promise<Status> {
  const chain = CHAINS[p.chain],
    asset = assetOf(p.chain, p.asset);
  if (p.kind !== "sent" || !chain || !asset || !p.tx || !p.to || !p.from || !p.amount)
    return { state: "mismatch", detail: "Incomplete payment details." };
  const units = toUnits(p.amount, asset.decimals);
  const missing = (): Status =>
    now - sentAt < chain.graceMs
      ? { state: "pending", detail: "Waiting for the network…" }
      : { state: "notfound", detail: `No such transaction on ${chain.name}.` };

  if (chain.family === "evm") {
    const tx = await rpc("eth_getTransactionByHash", [p.tx]);
    if (!tx) return missing();
    if (
      tx.chainId !== undefined &&
      tx.chainId !== null &&
      BigInt(tx.chainId) !== BigInt(chain.chainId!)
    )
      return { state: "mismatch", detail: "Transaction is on a different chain." };
    if (!same(tx.from, p.from))
      return { state: "mismatch", detail: "Sent from a different wallet than claimed." };
    const rc = await rpc("eth_getTransactionReceipt", [p.tx]);
    if (!rc) return { state: "pending", detail: "Waiting to be included in a block…" };
    if (rc.status !== "0x1")
      return { state: "failed", detail: "The transaction failed on-chain. No money moved." };
    if (!asset.token) {
      if (!same(tx.to, p.to))
        return { state: "mismatch", detail: "The money went to a different address." };
      const value = BigInt(tx.value ?? "0x0");
      if (value !== units)
        return {
          state: "mismatch",
          detail: `Transaction moved ${fromUnits(value, asset.decimals)} ${asset.symbol}, not ${p.amount}.`,
        };
    } else {
      const hit = (Array.isArray(rc.logs) ? rc.logs : []).some(
        (l: any) =>
          same(l?.address, asset.token!) &&
          Array.isArray(l.topics) &&
          same(l.topics[0], TRANSFER) &&
          same(l.topics[1], topicAddr(p.from!)) &&
          same(l.topics[2], topicAddr(p.to!)) &&
          typeof l.data === "string" &&
          /^0x[0-9a-fA-F]{1,64}$/.test(l.data) &&
          BigInt(l.data) === units,
      );
      if (!hit)
        return {
          state: "mismatch",
          detail: `No ${p.amount} ${asset.symbol} transfer to this address in that transaction.`,
        };
    }
    if (bind) {
      const tag = p.memo ? await payTag(bind.from, bind.to, p.memo) : "";
      const input = String(tx.input ?? tx.data ?? "").toLowerCase();
      const tagged = !!tag && input.endsWith(tag);
      const linked = !!bind.wallet && same(tx.from, bind.wallet);
      if (!tagged && !linked) return UNPROVEN;
    }
    return { state: "confirmed", detail: `Confirmed on ${chain.name}.` };
  }

  const tx = await rpc("getTransaction", [
    p.tx,
    { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
  ]);
  if (!tx) return missing();
  if (tx.meta?.err)
    return { state: "failed", detail: "The transaction failed on-chain. No money moved." };
  const ixs: any[] = tx.transaction?.message?.instructions ?? [];
  const tag = bind && p.memo ? "quanto:" + (await payTag(bind.from, bind.to, p.memo)) : "";
  const memos = ixs
    .filter((i) => i?.program === "spl-memo" && typeof i.parsed === "string")
    .map((i) => i.parsed as string);
  const tagged = !!tag && memos.includes(tag);
  // Older Quanto payments carried only the random nonce: real, but not tied to the sender.
  if (!tagged && !memos.includes("quanto:" + p.memo))
    return {
      state: "mismatch",
      detail: "This transaction isn't tagged for this message — it may be someone else's payment.",
    };
  if (!asset.token) {
    const ok = ixs.some(
      (i) =>
        i?.program === "system" &&
        i.parsed?.type === "transfer" &&
        i.parsed.info?.source === p.from &&
        i.parsed.info?.destination === p.to &&
        BigInt(i.parsed.info?.lamports ?? -1) === units,
    );
    if (!ok)
      return { state: "mismatch", detail: `No ${p.amount} SOL transfer to this address in that transaction.` };
  } else {
    const keys: any[] = tx.transaction?.message?.accountKeys ?? [];
    const keyAt = (n: number) => (typeof keys[n] === "string" ? keys[n] : keys[n]?.pubkey);
    // Token accounts owned by the recipient for this mint, per the chain's own balance records.
    const theirs = new Set(
      (tx.meta?.postTokenBalances ?? [])
        .filter((b: any) => b?.mint === asset.token && b.owner === p.to)
        .map((b: any) => keyAt(b.accountIndex)),
    );
    const ok = ixs.some(
      (i) =>
        i?.program === "spl-token" &&
        i.parsed?.type === "transferChecked" &&
        i.parsed.info?.mint === asset.token &&
        i.parsed.info?.authority === p.from &&
        theirs.has(i.parsed.info?.destination) &&
        i.parsed.info?.tokenAmount?.amount === units.toString(),
    );
    if (!ok)
      return {
        state: "mismatch",
        detail: `No ${p.amount} ${asset.symbol} transfer to this address in that transaction.`,
      };
  }
  if (bind && !tagged) return UNPROVEN;
  return { state: "confirmed", detail: "Confirmed on Solana." };
}

/** Identifies the on-chain transfer a message claims, to spot the same transaction claimed twice. */
export const claimKey = (p: Pay) =>
  p.chain + ":" + (CHAINS[p.chain]?.family === "evm" ? (p.tx || "").toLowerCase() : p.tx || "");
