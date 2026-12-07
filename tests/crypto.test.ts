import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import {
  createIdentity,
  validateCard,
  encryptMessage,
  decryptMessage,
  verifyEnvelope,
  request,
  verifyRequest,
  createVault,
  packVault,
  unlockVault,
  b64,
  un64,
  linkWallet,
  walletMessage,
  sign,
  canonical,
} from "../src/crypto.ts";
const alice = createIdentity("Alice test"),
  bob = createIdentity("Bob test"),
  eve = createIdentity("Eve test");
test("contact cards validate and bind both key types", async () => {
  await validateCard(alice.card);
  await assert.rejects(validateCard({ ...alice.card, kem: bob.card.kem }));
  await assert.rejects(validateCard({ ...alice.card, sign: bob.card.sign }));
  await assert.rejects(validateCard({ ...alice.card, name: "Fake Alice" }));
});
test("recipient and sender decrypt, unrelated identity cannot", async () => {
  const c = { text: "Private hello — こんにちは 👋" };
  const e = await encryptMessage(alice, bob.card, c);
  assert.deepEqual(await decryptMessage(bob, alice.card, e), c);
  assert.deepEqual(await decryptMessage(alice, alice.card, e), c);
  await assert.rejects(decryptMessage(eve, alice.card, e));
  assert(!JSON.stringify(e).includes(c.text));
});
test("fresh encryption has independent encapsulation and nonces", async () => {
  const a = await encryptMessage(alice, bob.card, { text: "same" }),
    b = await encryptMessage(alice, bob.card, { text: "same" });
  assert.notEqual(a.recipient.kem, b.recipient.kem);
  assert.notEqual(a.recipient.cipher, b.recipient.cipher);
  assert.notEqual(a.recipient.nonce, b.recipient.nonce);
  assert.notEqual(a.sender.kem, a.recipient.kem);
});
test("envelope rejects sender, recipient, timestamp, ID and ciphertext tampering", async () => {
  const e = await encryptMessage(alice, bob.card, { text: "Authenticated" });
  for (const changed of [
    { ...e, from: eve.card.id },
    { ...e, to: eve.card.id },
    { ...e, time: e.time + 1 },
    { ...e, id: crypto.randomUUID() },
    { ...e, recipient: { ...e.recipient, cipher: b64(new Uint8Array(32)) } },
  ]) {
    assert.equal(verifyEnvelope(changed, alice.card), false);
    await assert.rejects(decryptMessage(bob, alice.card, changed));
  }
  assert.equal(verifyEnvelope(e, eve.card), false);
});
test("even a correctly re-signed ciphertext swap fails AEAD context binding", async () => {
  const e = await encryptMessage(alice, bob.card, { text: "A" }),
    other = await encryptMessage(alice, bob.card, { text: "B" });
  const changed = { ...e, recipient: other.recipient };
  const { signature, ...body } = changed;
  changed.signature = sign(alice, { domain: "quanto.envelope.v1", ...body });
  assert(verifyEnvelope(changed, alice.card));
  await assert.rejects(decryptMessage(bob, alice.card, changed));
});
test("binary attachments round trip at supported maximum", async () => {
  const data = new Uint8Array(262144);
  for (let k = 0; k < data.length; k++) data[k] = k % 256;
  const content = {
    text: "",
    file: {
      name: "binary.dat",
      type: "application/octet-stream",
      data: b64(data),
      size: data.length,
    },
  };
  const e = await encryptMessage(alice, bob.card, content);
  assert.deepEqual(await decryptMessage(bob, alice.card, e), content);
});
test("invalid or oversized content is rejected", async () => {
  await assert.rejects(encryptMessage(alice, bob.card, { text: "" }));
  await assert.rejects(
    encryptMessage(alice, bob.card, { text: "x".repeat(12001) }),
  );
  await assert.rejects(
    encryptMessage(alice, bob.card, {
      text: "",
      file: {
        name: "x",
        type: "x",
        data: b64(new Uint8Array(262145)),
        size: 262145,
      },
    }),
  );
  await assert.rejects(
    encryptMessage(alice, bob.card, {
      text: "",
      file: { name: "x", type: "x", data: b64(new Uint8Array(10)), size: 11 },
    }),
  );
});
test("saved messages encrypt to self", async () => {
  const e = await encryptMessage(alice, alice.card, { text: "Note to self" });
  assert.equal(
    (await decryptMessage(alice, alice.card, e)).text,
    "Note to self",
  );
});
test("request signatures bind operation, data and identity", () => {
  const b = request(alice, "sync", { after: 0 });
  assert(verifyRequest(alice.card, b));
  assert(!verifyRequest(alice.card, { ...b, action: "send" }));
  assert(!verifyRequest(alice.card, { ...b, data: { after: 1 } }));
  assert(!verifyRequest(bob.card, b));
  assert(!verifyRequest(alice.card, { ...b, time: 0 }));
});
test("vault and contact trust state survive encrypted backup restore", async () => {
  const p = { identity: alice, contacts: [{ card: bob.card, verified: true }] };
  const u = await createVault(p, "correct horse test battery");
  const v = await packVault(u);
  const json = JSON.stringify(v);
  assert(!json.includes(alice.signSecret));
  assert(!json.includes(alice.kemSecret));
  assert(!json.includes("Bob test"));
  const restored = await unlockVault(v, "correct horse test battery");
  assert.deepEqual(restored.profile, p);
  const second = await packVault(u);
  assert.notEqual(second.nonce, v.nonce);
});
test("wrong password, altered vault and excessive KDF parameters are rejected", async () => {
  const u = await createVault(
    { identity: alice, contacts: [] },
    "a long test password",
  );
  const v = await packVault(u);
  await assert.rejects(unlockVault(v, "wrong password"));
  const bits = un64(v.cipher);
  bits[0] ^= 1;
  await assert.rejects(
    unlockVault({ ...v, cipher: b64(bits) }, "a long test password"),
  );
  await assert.rejects(
    unlockVault(
      { ...v, iterations: 999999999 as 600000 },
      "a long test password",
    ),
  );
  await assert.rejects(createVault({ identity: alice, contacts: [] }, "short"));
});
test("Ethereum signature binds the specific Quanto identity", async () => {
  const wallet = privateKeyToAccount(("0x" + "11".repeat(32)) as `0x${string}`);
  const signature = await wallet.signMessage({
    message: walletMessage(alice.card.id),
  });
  const linked = await linkWallet(alice, {
    address: wallet.address,
    signature,
  });
  await validateCard(linked.card);
  assert.equal(linked.card.id, alice.card.id);
  await assert.rejects(linkWallet(bob, { address: wallet.address, signature }));
});
test("canonical encoding is independent of property order", () =>
  assert.equal(canonical({ b: 2, a: 1 }), canonical({ a: 1, b: 2 })));

test("combined text and attachment size stays within the transport budget", async () => {
  await assert.rejects(
    encryptMessage(alice, bob.card, {
      text: "\u0000".repeat(12000),
      file: {
        name: "maximum.bin",
        type: "application/octet-stream",
        size: 262144,
        data: b64(new Uint8Array(262144)),
      },
    }),
    /together are too large/,
  );
});
