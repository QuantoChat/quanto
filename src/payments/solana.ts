import { base58 } from "@scure/base";

/** Builds Solana transfers without the full web3.js library (legacy transaction format). */
export const SYSTEM = "11111111111111111111111111111111";
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export const key = (s: string) => {
  const b = base58.decode(s);
  if (b.length !== 32) throw Error("Invalid Solana address.");
  return b;
};
// Ed25519 field: p = 2^255 - 19, d = -121665/121666.
const P = 2n ** 255n - 19n;
const mod = (a: bigint) => ((a % P) + P) % P;
function pow(b: bigint, e: bigint) {
  let r = 1n;
  for (b = mod(b); e > 0n; e >>= 1n, b = (b * b) % P) if (e & 1n) r = (r * b) % P;
  return r;
}
const D = mod(-121665n * pow(121666n, P - 2n));
/**
 * Whether 32 bytes decode to a curve point, as Solana checks it (curve25519-dalek decompress):
 * x^2 = (y^2 - 1) / (d*y^2 + 1) must have a square root mod p.
 */
export function onCurve(b: Uint8Array) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b[i] & 0x7f : b[i]);
  const y2 = mod(y * y);
  const u = mod(y2 - 1n),
    v = mod(D * y2 + 1n);
  const x2 = mod(u * pow(v, P - 2n));
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}
const sha256 = async (b: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
};
/** Program-derived address, as Solana's find_program_address computes it. */
export async function findPda(seeds: Uint8Array[], program: string): Promise<string> {
  const pid = key(program),
    tag = new TextEncoder().encode("ProgramDerivedAddress");
  for (let bump = 255; bump >= 0; bump--) {
    const h = await sha256(cat(...seeds, Uint8Array.of(bump), pid, tag));
    if (!onCurve(h)) return base58.encode(h);
  }
  throw Error("No program address.");
}
/** The owner's associated token account for a mint. */
export const ataOf = (owner: string, mint: string) =>
  findPda([key(owner), key(TOKEN), key(mint)], ATA);

type Meta = { pubkey: string; signer: boolean; writable: boolean };
type Ix = { program: string; keys: Meta[]; data: Uint8Array };
const cu16 = (n: number) => {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    if (!n) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
};
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

/** Serialises an unsigned legacy transaction (signature slots zeroed) for the wallet to sign. */
export function compile(payer: string, ixs: Ix[], blockhash: string): Uint8Array {
  const metas = new Map<string, Meta>([[payer, { pubkey: payer, signer: true, writable: true }]]);
  const add = (m: Meta) => {
    const old = metas.get(m.pubkey);
    metas.set(m.pubkey, old ? { ...old, signer: old.signer || m.signer, writable: old.writable || m.writable } : { ...m });
  };
  for (const ix of ixs) {
    ix.keys.forEach(add);
    add({ pubkey: ix.program, signer: false, writable: false });
  }
  const all = [...metas.values()];
  const rank = (m: Meta) => (m.pubkey === payer ? 0 : m.signer ? (m.writable ? 1 : 2) : m.writable ? 3 : 4);
  const order = all.map((m, i) => [m, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([m]) => m);
  const index = new Map(order.map((m, i) => [m.pubkey, i]));
  const signers = order.filter((m) => m.signer);
  const header = Uint8Array.of(
    signers.length,
    signers.filter((m) => !m.writable).length,
    order.filter((m) => !m.signer && !m.writable).length,
  );
  const body = ixs.map((ix) =>
    cat(
      Uint8Array.of(index.get(ix.program)!),
      cu16(ix.keys.length),
      Uint8Array.from(ix.keys.map((k) => index.get(k.pubkey)!)),
      cu16(ix.data.length),
      ix.data,
    ),
  );
  const message = cat(
    header,
    cu16(order.length),
    ...order.map((m) => key(m.pubkey)),
    key(blockhash),
    cu16(ixs.length),
    ...body,
  );
  return cat(cu16(signers.length), new Uint8Array(64 * signers.length), message);
}

/** SOL or SPL-token transfer plus a memo tag tying the transaction to the chat message. */
export async function transferTx(o: {
  from: string;
  to: string;
  units: bigint;
  memo: string;
  blockhash: string;
  mint?: string;
  decimals?: number;
}): Promise<Uint8Array> {
  const memo: Ix = {
    program: MEMO,
    keys: [],
    data: new TextEncoder().encode("quanto:" + o.memo),
  };
  if (!o.mint) {
    const data = cat(Uint8Array.of(2, 0, 0, 0), u64(o.units));
    return compile(
      o.from,
      [
        {
          program: SYSTEM,
          keys: [
            { pubkey: o.from, signer: true, writable: true },
            { pubkey: o.to, signer: false, writable: true },
          ],
          data,
        },
        memo,
      ],
      o.blockhash,
    );
  }
  const src = await ataOf(o.from, o.mint),
    dst = await ataOf(o.to, o.mint);
  return compile(
    o.from,
    [
      // Opens the recipient's token account if it doesn't exist yet (no-op otherwise).
      {
        program: ATA,
        keys: [
          { pubkey: o.from, signer: true, writable: true },
          { pubkey: dst, signer: false, writable: true },
          { pubkey: o.to, signer: false, writable: false },
          { pubkey: o.mint, signer: false, writable: false },
          { pubkey: SYSTEM, signer: false, writable: false },
          { pubkey: TOKEN, signer: false, writable: false },
        ],
        data: Uint8Array.of(1),
      },
      {
        program: TOKEN,
        keys: [
          { pubkey: src, signer: false, writable: true },
          { pubkey: o.mint, signer: false, writable: false },
          { pubkey: dst, signer: false, writable: true },
          { pubkey: o.from, signer: true, writable: false },
        ],
        data: cat(Uint8Array.of(12), u64(o.units), Uint8Array.of(o.decimals ?? 6)),
      },
      memo,
    ],
    o.blockhash,
  );
}
export const sigText = (sig: Uint8Array) => base58.encode(sig);
