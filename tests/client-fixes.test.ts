import test from "node:test";
import assert from "node:assert/strict";
import { createIdentity, encryptMessage, validateContent, isControl, type Content } from "../src/crypto.ts";
import { toUnits } from "../src/payments/chains.ts";
import { validatePay, type Pay } from "../src/payments/types.ts";
import { payTag, verifyPayment, type Rpc } from "../src/payments/verify.ts";
import { fold, pruneGone, type Msg } from "../src/features.ts";

const EVM_A = "0x1111111111111111111111111111111111111111",
  EVM_B = "0x2222222222222222222222222222222222222222",
  HASH = "0x" + "ab".repeat(32),
  SOL_A = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T",
  SOL_B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdVTV3Lp2wE1g",
  SIG = "5".repeat(88);
const ALICE = "a".repeat(64),
  MALLORY = "c".repeat(64),
  ME = "b".repeat(64);
const fake =
  (answers: Record<string, unknown>): Rpc =>
  async (method) =>
    answers[method] ?? null;
const now = Date.now();
const nonce = "0123456789abcdef";

test("payment tag depends on sender, recipient and nonce", async () => {
  const t = await payTag(ALICE, ME, nonce);
  assert.match(t, /^[0-9a-f]{32}$/);
  assert.equal(t, await payTag(ALICE, ME, nonce));
  assert.notEqual(t, await payTag(MALLORY, ME, nonce));
  assert.notEqual(t, await payTag(ALICE, MALLORY, nonce));
  assert.notEqual(t, await payTag(ALICE, ME, "fedcba9876543210"));
});

test("EVM: someone else's real payment can't be claimed as your own", async () => {
  const tag = await payTag(ALICE, ME, nonce);
  const p: Pay = { kind: "sent", chain: "base", asset: "ETH", to: EVM_A, from: EVM_B, amount: "0.25", tx: HASH, memo: nonce };
  validatePay(p);
  const tx = (input: string) => ({
    from: EVM_B,
    to: EVM_A,
    value: "0x" + toUnits("0.25", 18).toString(16),
    chainId: "0x2105",
    input,
  });
  const rc = { status: "0x1", logs: [] };
  const v = (input: string, bind: Parameters<typeof verifyPayment>[4]) =>
    verifyPayment(p, fake({ eth_getTransactionByHash: tx(input), eth_getTransactionReceipt: rc }), now, now, bind);
  // Alice's tagged payment, claimed by Alice: confirmed.
  assert.equal((await v("0x" + tag, { from: ALICE, to: ME })).state, "confirmed");
  // Mallory copies Alice's claim: the chain shows a real transfer, but it isn't Mallory's.
  assert.equal((await v("0x" + tag, { from: MALLORY, to: ME })).state, "unverified");
  // Untagged transfer: only the sender's signed linked wallet proves it.
  assert.equal((await v("0x", { from: ALICE, to: ME })).state, "unverified");
  assert.equal((await v("0x", { from: ALICE, to: ME, wallet: EVM_B })).state, "confirmed");
  assert.equal((await v("0x", { from: MALLORY, to: ME, wallet: EVM_A })).state, "unverified");
  // Token transfer: the tag rides at the end of the transfer calldata.
  const pt: Pay = { ...p, asset: "USDC", amount: "3" };
  const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const units = toUnits("3", 6);
  const log = {
    address: USDC_BASE.toLowerCase(),
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0x" + EVM_B.slice(2).padStart(64, "0"),
      "0x" + EVM_A.slice(2).padStart(64, "0"),
    ],
    data: "0x" + units.toString(16).padStart(64, "0"),
  };
  const call = "0xa9059cbb" + EVM_A.slice(2).padStart(64, "0") + units.toString(16).padStart(64, "0");
  const vt = (input: string, from: string) =>
    verifyPayment(
      pt,
      fake({
        eth_getTransactionByHash: { from: EVM_B, to: USDC_BASE, value: "0x0", chainId: "0x2105", input },
        eth_getTransactionReceipt: { status: "0x1", logs: [log] },
      }),
      now,
      now,
      { from, to: ME },
    );
  assert.equal((await vt(call + tag, ALICE)).state, "confirmed");
  assert.equal((await vt(call + tag, MALLORY)).state, "unverified");
  assert.equal((await vt(call, ALICE)).state, "unverified");
});

test("Solana: memo must carry the sender tag; old nonce-only memos are unproven", async () => {
  const p: Pay = { kind: "sent", chain: "sol", asset: "SOL", to: SOL_A, from: SOL_B, amount: "0.5", tx: SIG, memo: nonce };
  const tag = await payTag(ALICE, ME, nonce);
  const tx = (memo?: string) => ({
    meta: { err: null, postTokenBalances: [] },
    transaction: {
      message: {
        accountKeys: [],
        instructions: [
          { program: "system", parsed: { type: "transfer", info: { source: SOL_B, destination: SOL_A, lamports: 500_000_000 } } },
          ...(memo ? [{ program: "spl-memo", parsed: memo }] : []),
        ],
      },
    },
  });
  const v = (memo: string | undefined, from: string) =>
    verifyPayment(p, fake({ getTransaction: tx(memo) }), now, now, { from, to: ME });
  assert.equal((await v("quanto:" + tag, ALICE)).state, "confirmed");
  assert.equal((await v("quanto:" + tag, MALLORY)).state, "mismatch"); // tagged for someone else
  assert.equal((await v("quanto:" + nonce, ALICE)).state, "unverified");
  assert.equal((await v(undefined, ALICE)).state, "mismatch");
});

const msg = (id: string, from: string, content: Partial<Content>, time = now): Msg => ({
  envelope: { v: 1, id, from, to: ME, time } as Msg["envelope"],
  content: { text: "", ...content } as Content,
});
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("deleted-for-everyone and expired messages are erased, not just hidden", () => {
  const msgs = [
    msg(ID(1), ALICE, { text: "secret" }),
    msg(ID(2), ALICE, { del: { id: ID(1) } }),
    msg(ID(3), ALICE, { text: "keep" }),
    msg(ID(4), MALLORY, { del: { id: ID(3) } }), // not the author: ignored
    msg(ID(5), ALICE, { text: "gone soon", ttl: 5 }, now - 10_000),
    msg(ID(6), ALICE, { text: "still here", ttl: 60 }, now - 10_000),
  ];
  const out = pruneGone(msgs, now);
  assert.deepEqual(
    out.map((m) => m.envelope.id),
    [ID(2), ID(3), ID(4), ID(6)],
  );
  assert.equal(pruneGone(out, now), out); // nothing more to erase: same array
});

test("a reply quote shows the real author, not the one the replier claims", () => {
  const msgs = [
    msg(ID(1), ALICE, { text: "original" }),
    msg(ID(2), MALLORY, { text: "reply", reply: { id: ID(1), from: ME, text: "original" } }, now + 1),
  ];
  const v = fold(msgs, ME, now + 5).byId.get(ID(2))!;
  assert.equal(v.replyTo?.from, ALICE);
});

test("delete-chat notice is a valid, invisible control message", async () => {
  const a = createIdentity("A"),
    b = createIdentity("B");
  validateContent({ text: "", clear: true });
  assert.equal(isControl({ text: "", clear: true }), true);
  assert.throws(() => validateContent({ text: "", clear: false as unknown as true }));
  await encryptMessage(a, b.card, { text: "", clear: true });
});
