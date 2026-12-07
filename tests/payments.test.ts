import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { createIdentity, request, validateContent, type Identity } from "../src/crypto.ts";
import { fromUnits, toUnits } from "../src/payments/chains.ts";
import { payText, type Pay } from "../src/payments/types.ts";
import { verifyPayment, type Rpc } from "../src/payments/verify.ts";
import { onCurve } from "../src/payments/solana.ts";

const EVM_A = "0x1111111111111111111111111111111111111111",
  EVM_B = "0x2222222222222222222222222222222222222222",
  HASH = "0x" + "ab".repeat(32),
  SOL_A = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T",
  SOL_B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdVTV3Lp2wE1g",
  SIG = "5".repeat(88),
  USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  USDC_SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const content = (pay: Pay) => ({ text: payText(pay), pay });
const ok = (pay: Pay) => assert.doesNotThrow(() => validateContent(content(pay)), JSON.stringify(pay));
const bad = (pay: unknown, extra: object = {}) =>
  assert.throws(() => validateContent({ ...content(pay as Pay), ...extra } as any), JSON.stringify(pay));

test("payment content: valid shapes pass, everything else is refused", () => {
  ok({ kind: "ask", chain: "base", asset: "ETH" });
  ok({ kind: "ask", chain: "sol", asset: "USDC", amount: "12.5" });
  ok({ kind: "addr", chain: "rh", asset: "ETH", to: EVM_A });
  ok({ kind: "addr", chain: "bnb", asset: "USDT", to: EVM_A, amount: "100" });
  ok({ kind: "sent", chain: "eth", asset: "USDC", to: EVM_A, from: EVM_B, amount: "0.000001", tx: HASH });
  ok({ kind: "sent", chain: "sol", asset: "SOL", to: SOL_A, from: SOL_B, amount: "0.5", tx: SIG, memo: "0123456789abcdef" });
  bad({ kind: "pay", chain: "base", asset: "ETH" });
  bad({ kind: "ask", chain: "polygon", asset: "ETH" });
  bad({ kind: "ask", chain: "rh", asset: "USDC" }); // no USDC on Robinhood Chain here
  bad({ kind: "ask", chain: "bnb", asset: "ETH" });
  bad({ kind: "addr", chain: "base", asset: "ETH", to: SOL_A });
  bad({ kind: "addr", chain: "sol", asset: "SOL", to: EVM_A });
  bad({ kind: "addr", chain: "base", asset: "ETH", to: EVM_A, amount: "0" });
  bad({ kind: "addr", chain: "base", asset: "USDC", to: EVM_A, amount: "1.0000001" }); // 7 decimals
  bad({ kind: "addr", chain: "base", asset: "ETH", to: EVM_A, amount: "-1" });
  bad({ kind: "addr", chain: "base", asset: "ETH", to: EVM_A, amount: "1e5" });
  bad({ kind: "addr", chain: "base", asset: "ETH", to: EVM_A, tx: HASH });
  bad({ kind: "ask", chain: "base", asset: "ETH", to: EVM_A });
  bad({ kind: "sent", chain: "base", asset: "ETH", to: EVM_A, from: EVM_B, tx: HASH }); // no amount
  bad({ kind: "sent", chain: "base", asset: "ETH", to: EVM_A, from: EVM_B, amount: "1", tx: SIG });
  ok({ kind: "sent", chain: "base", asset: "ETH", to: EVM_A, from: EVM_B, amount: "1", tx: HASH, memo: "0123456789abcdef" }); // sender-tag nonce
  bad({ kind: "sent", chain: "base", asset: "ETH", to: EVM_A, from: EVM_B, amount: "1", tx: HASH, memo: "not-hex" });
  bad({ kind: "sent", chain: "sol", asset: "SOL", to: SOL_A, from: SOL_B, amount: "1", tx: SIG }); // memo required
  bad({ kind: "ask", chain: "base", asset: "ETH", note: "hi" }); // unknown field
  bad({ kind: "ask", chain: "base", asset: "ETH" }, { poll: { q: "x", opts: ["a", "b"], multi: false } });
  bad({ kind: "ask", chain: "base", asset: "ETH" }, {
    group: { id: "00000000-0000-0000-0000-000000000000", digest: "a".repeat(64), batch: "00000000-0000-0000-0000-000000000000" },
  });
});

test("amount conversion is exact", () => {
  assert.equal(toUnits("1.5", 18), 1500000000000000000n);
  assert.equal(toUnits("0.000001", 6), 1n);
  assert.throws(() => toUnits("0.0000001", 6));
  assert.equal(fromUnits(1500000000000000000n, 18), "1.5");
  assert.equal(fromUnits(1n, 6), "0.000001");
  assert.equal(fromUnits(0n, 9), "0");
});

// ---- On-chain checks against a fake node.
const fake =
  (answers: Record<string, unknown>): Rpc =>
  async (method) =>
    answers[method] ?? null;
const now = Date.now();
const evmSent: Pay = { kind: "sent", chain: "base", asset: "ETH", to: EVM_A, from: EVM_B, amount: "0.25", tx: HASH };
const evmTx = { from: EVM_B, to: EVM_A, value: "0x" + toUnits("0.25", 18).toString(16), chainId: "0x2105" };
const okReceipt = { status: "0x1", logs: [] };

test("EVM native: confirmed only when sender, recipient, amount and status all match", async () => {
  const v = (tx: unknown, rc: unknown, sentAt = now) =>
    verifyPayment(evmSent, fake({ eth_getTransactionByHash: tx, eth_getTransactionReceipt: rc }), sentAt, now);
  assert.equal((await v(evmTx, okReceipt)).state, "confirmed");
  assert.equal((await v({ ...evmTx, to: EVM_B }, okReceipt)).state, "mismatch");
  assert.equal((await v({ ...evmTx, value: "0x1" }, okReceipt)).state, "mismatch");
  assert.equal((await v({ ...evmTx, from: EVM_A }, okReceipt)).state, "mismatch");
  assert.equal((await v({ ...evmTx, chainId: "0x1" }, okReceipt)).state, "mismatch");
  assert.equal((await v(evmTx, { status: "0x0", logs: [] })).state, "failed");
  assert.equal((await v(evmTx, null)).state, "pending");
  assert.equal((await v(null, null)).state, "pending"); // fake or not yet seen, within grace
  assert.equal((await v(null, null, now - 60 * 60_000)).state, "notfound"); // made-up hash
});

test("EVM token: needs the exact Transfer log from the token contract", async () => {
  const p: Pay = { ...evmSent, asset: "USDC", amount: "12.34" };
  const units = toUnits("12.34", 6);
  const log = (o: object = {}) => ({
    address: USDC_BASE.toLowerCase(),
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0x" + EVM_B.slice(2).padStart(64, "0"),
      "0x" + EVM_A.slice(2).padStart(64, "0"),
    ],
    data: "0x" + units.toString(16).padStart(64, "0"),
    ...o,
  });
  const v = (logs: unknown[]) =>
    verifyPayment(p, fake({ eth_getTransactionByHash: { ...evmTx, to: USDC_BASE, value: "0x0" }, eth_getTransactionReceipt: { status: "0x1", logs } }), now, now);
  assert.equal((await v([log()])).state, "confirmed");
  assert.equal((await v([log({ data: "0x" + (units - 1n).toString(16).padStart(64, "0") })])).state, "mismatch");
  assert.equal((await v([log({ address: EVM_A })])).state, "mismatch"); // look-alike token
  assert.equal((await v([])).state, "mismatch");
});

test("Solana: needs the memo tag plus the exact transfer", async () => {
  const memo = "0123456789abcdef";
  const p: Pay = { kind: "sent", chain: "sol", asset: "SOL", to: SOL_A, from: SOL_B, amount: "0.5", tx: SIG, memo };
  const tx = (ixs: unknown[], err: unknown = null) => ({
    meta: { err, postTokenBalances: [] },
    transaction: { message: { accountKeys: [], instructions: ixs } },
  });
  const memoIx = { program: "spl-memo", parsed: "quanto:" + memo };
  const transfer = (lamports: number, destination = SOL_A) => ({
    program: "system",
    parsed: { type: "transfer", info: { source: SOL_B, destination, lamports } },
  });
  const v = (t: unknown, sentAt = now) => verifyPayment(p, fake({ getTransaction: t }), sentAt, now);
  assert.equal((await v(tx([transfer(500_000_000), memoIx]))).state, "confirmed");
  assert.equal((await v(tx([transfer(500_000_000)]))).state, "mismatch"); // someone else's payment
  assert.equal((await v(tx([transfer(400_000_000), memoIx]))).state, "mismatch");
  assert.equal((await v(tx([transfer(500_000_000, SOL_B), memoIx]))).state, "mismatch");
  assert.equal((await v(tx([transfer(500_000_000), memoIx], { InstructionError: [0, "x"] }))).state, "failed");
  assert.equal((await v(null, now - 60 * 60_000)).state, "notfound");

  const pu: Pay = { ...p, asset: "USDC", amount: "3" };
  const usdc = (owner: string, amount = "3000000") => ({
    meta: { err: null, postTokenBalances: [{ accountIndex: 2, mint: USDC_SOL, owner }] },
    transaction: {
      message: {
        accountKeys: [{ pubkey: SOL_B }, { pubkey: "SrcAta1111111111111111111111111111111111111" }, { pubkey: "DstAta1111111111111111111111111111111111111" }],
        instructions: [
          { program: "spl-token", parsed: { type: "transferChecked", info: { source: "SrcAta1111111111111111111111111111111111111", destination: "DstAta1111111111111111111111111111111111111", mint: USDC_SOL, authority: SOL_B, tokenAmount: { amount } } } },
          memoIx,
        ],
      },
    },
  });
  const vu = (t: unknown) => verifyPayment(pu, fake({ getTransaction: t }), now, now);
  assert.equal((await vu(usdc(SOL_A))).state, "confirmed");
  assert.equal((await vu(usdc(SOL_B))).state, "mismatch"); // tokens landed in an account the recipient doesn't own
  assert.equal((await vu(usdc(SOL_A, "2999999"))).state, "mismatch");
});

test("on-curve check agrees with a reference Ed25519 implementation", () => {
  let points = 0;
  for (let i = 0; i < 3000; i++) {
    const b = crypto.getRandomValues(new Uint8Array(32));
    let ref = true;
    try {
      ed25519.Point.fromBytes(b, true);
    } catch {
      ref = false;
    }
    assert.equal(onCurve(b), ref, Buffer.from(b).toString("hex"));
    if (ref) points++;
  }
  assert.ok(points > 1000 && points < 2000); // about half of random strings are points
});

// ---- Relay: authenticated, allowlisted chain reads.
const dir = mkdtempSync(join(tmpdir(), "quanto-pay-"));
let origin = "",
  proc: ReturnType<typeof spawn>,
  node: Server,
  nodeUrl = "",
  big = false;
const seen: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function post(i: Identity, action: string, data: unknown, mutate?: (b: any) => void) {
  const body = request(i, action, data) as any;
  mutate?.(body);
  const r = await fetch(origin + "/api/" + action, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
let a: Identity, b: Identity;
test.before(async () => {
  node = createServer((req, res) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => {
      const j = JSON.parse(s);
      seen.push(j.method);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: big ? "x".repeat(600_000) : { echo: j.method } }));
    });
  });
  await new Promise<void>((r) => node.listen(0, "127.0.0.1", () => r()));
  nodeUrl = "http://127.0.0.1:" + (node.address() as { port: number }).port;
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: "0", QUANTO_NEW_IDS_PER_IP_HOUR: "100000", QUANTO_DB: join(dir, "relay.sqlite"), QUANTO_RPC_BASE: nodeUrl, QUANTO_RPC_SOL: nodeUrl, QUANTO_RPC_ETH: "http://example.com" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (x) => {
    const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (m) origin = m[0];
  });
  for (let n = 0; n < 100 && !origin; n++) await sleep(100);
  for (let n = 0; n < 50; n++) {
    try { if ((await fetch(origin + "/api/ready")).ok) break; } catch {}
    await sleep(100);
  }
  [a, b] = ["Ada", "Bo"].map((n) => createIdentity(n));
  for (const i of [a, b]) assert.equal((await post(i, "register", { card: i.card })).status, 200);
});
test.after(() => {
  proc.kill();
  node.close();
  rmSync(dir, { recursive: true, force: true });
});

test("chain reads: signed requests only, allowlisted chains/methods/params", async () => {
  const rd = { chain: "base", method: "eth_getTransactionReceipt", params: [HASH] };
  const r = await post(a, "chain-rpc", rd);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result, { echo: "eth_getTransactionReceipt" });
  assert.equal((await post(a, "chain-rpc", rd, (x) => (x.signature = b.card.id))).status, 401);
  assert.equal((await post(a, "chain-rpc", { ...rd, chain: "polygon" })).status, 400);
  for (const method of ["eth_sendRawTransaction", "eth_call", "eth_getLogs", "debug_traceTransaction", "sendTransaction"])
    assert.equal((await post(a, "chain-rpc", { chain: "base", method, params: [] })).status, 400, method);
  assert.equal((await post(a, "chain-rpc", { ...rd, params: ["0x12"] })).status, 400);
  assert.equal((await post(a, "chain-rpc", { ...rd, params: [HASH, "extra"] })).status, 400);
  assert.equal((await post(a, "chain-rpc", { chain: "sol", method: "getTransaction", params: [SIG, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }] })).status, 200);
  assert.equal((await post(a, "chain-rpc", { chain: "sol", method: "getTransaction", params: [SIG, { encoding: "base64" }] })).status, 400);
  assert.equal((await post(a, "chain-rpc", { chain: "sol", method: "getAccountInfo", params: [SOL_A, { encoding: "jsonParsed", dataSlice: { offset: 0, length: 1 } }] })).status, 400);
  assert.equal((await post(a, "chain-rpc", { chain: "sol", method: "sendTransaction", params: ["x"] })).status, 400);
  // Non-https upstreams other than a local test node are never used.
  assert.equal((await post(a, "chain-rpc", { chain: "eth", method: "eth_chainId", params: [] })).status, 503);
  assert.ok(!seen.includes("eth_sendRawTransaction") && !seen.includes("sendTransaction"));
  big = true;
  assert.equal((await post(a, "chain-rpc", { chain: "base", method: "eth_chainId", params: [] })).status, 502);
  big = false;
});

test("chain reads are rate limited per account", async () => {
  let limited = 0;
  for (let n = 0; n < 125; n++)
    if ((await post(b, "chain-rpc", { chain: "base", method: "eth_blockNumber", params: [] })).status === 429) limited++;
  assert.ok(limited >= 4 && limited <= 5, "limited " + limited);
});
