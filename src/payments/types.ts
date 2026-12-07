import {
  AMOUNT,
  CHAINS,
  EVM_HASH,
  SOL_SIGNATURE,
  assetOf,
  isAddress,
  toUnits,
  type Asset,
  type ChainId,
} from "./chains";

/**
 * A payment item inside an end-to-end encrypted, signed chat message.
 * - ask:  "send me your address on this chain" (optional amount they plan to send)
 * - addr: "my address on this chain" (with an amount it is a payment request)
 * - sent: "I paid you" — chain, asset, amount, payer, recipient, transaction
 */
export type Pay = {
  kind: "ask" | "addr" | "sent";
  chain: ChainId;
  asset: Asset;
  to?: string;
  amount?: string;
  from?: string;
  tx?: string;
  /** Random nonce; the transaction carries a tag derived from it (see payTag). */
  memo?: string;
};
const KEYS = new Set(["kind", "chain", "asset", "to", "amount", "from", "tx", "memo"]);

export function validatePay(p: Pay) {
  const bad = (why: string) => {
    throw Error("Invalid payment: " + why + ".");
  };
  if (!p || typeof p !== "object" || Array.isArray(p)) bad("shape");
  for (const k of Object.keys(p)) if (!KEYS.has(k)) bad("field");
  if (!["ask", "addr", "sent"].includes(p.kind)) bad("kind");
  const chain = CHAINS[p.chain as ChainId];
  if (typeof p.chain !== "string" || !Object.hasOwn(CHAINS, p.chain)) bad("chain");
  const asset = assetOf(p.chain, p.asset);
  if (!asset) bad("asset");
  if (p.amount !== undefined) {
    if (typeof p.amount !== "string" || !AMOUNT.test(p.amount)) bad("amount");
    let units = 0n;
    try {
      units = toUnits(p.amount, asset!.decimals);
    } catch {
      bad("amount precision");
    }
    if (units <= 0n) bad("amount");
  }
  if (p.kind === "ask") {
    if (p.to !== undefined || p.from !== undefined || p.tx !== undefined || p.memo !== undefined)
      bad("ask fields");
    return;
  }
  if (!isAddress(p.chain, p.to)) bad("recipient address");
  if (p.kind === "addr") {
    if (p.from !== undefined || p.tx !== undefined || p.memo !== undefined) bad("address fields");
    return;
  }
  if (p.amount === undefined) bad("missing amount");
  if (!isAddress(p.chain, p.from)) bad("payer address");
  if (typeof p.tx !== "string" || !(chain.family === "sol" ? SOL_SIGNATURE : EVM_HASH).test(p.tx))
    bad("transaction id");
  // Random nonce behind the transaction's sender tag (required on Solana, optional on EVM).
  if (chain.family === "sol" || p.memo !== undefined)
    if (typeof p.memo !== "string" || !/^[a-f0-9]{16}$/.test(p.memo)) bad("memo");
}

/** Plain text shown by apps that don't understand payments (older Quanto versions). */
export function payText(p: Pay): string {
  const where = CHAINS[p.chain].name;
  const amt = p.amount ? p.amount + " " + p.asset : p.asset;
  if (p.kind === "ask") return `Asked for your ${where} address to send ${amt}.`;
  if (p.kind === "addr")
    return p.amount
      ? `Payment request: ${amt} on ${where} to ${p.to}`
      : `My ${where} address: ${p.to}`;
  return `Sent ${amt} on ${where}. Transaction: ${p.tx}`;
}
