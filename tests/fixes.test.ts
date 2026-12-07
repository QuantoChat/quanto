// Regression tests for the 2026-12-05 deep-audit findings (audits/2026-12-05-deep/REPORT.md).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIdentity,
  updateProfile,
  createVault,
  packVault,
  encryptMessage,
  request,
  sign,
  b64,
  hash,
  verifyRequest,
  type Identity,
} from "../src/crypto.ts";
import {
  createGroup,
  memberStateBody,
  activeMembers,
  batchBody,
  groupCommit,
  groupDigest,
  groupSalt,
  checkGroupCommit,
  isCallSignalText,
  type Group,
} from "../src/social.ts";
import {
  channelBody,
  accessBody,
  revokeBody,
  signedPost,
  verifyChannel,
} from "../src/channelProtocol.ts";
import { loginToken } from "../src/account.ts";

const dir = mkdtempSync(join(tmpdir(), "quanto-fixes-"));
let origin = "",
  ipSeq = 0;
const proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
  env: {
    ...process.env,
    PORT: "0",
    QUANTO_DB: join(dir, "relay.sqlite"),
    QUANTO_IP_PER_MINUTE: "400",
    QUANTO_NEW_IDS_PER_IP_HOUR: "3",
    QUANTO_NEW_IDS_PER_MINUTE: "100000",
    QUANTO_TURN_SECRET: "test-only-secret",
    QUANTO_TURN_HOST: "turn.example.test",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
proc.stdout!.on("data", (x) => {
  const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
  if (m) origin = m[0];
});
async function raw(action: string, data: unknown, ip = "10.0.0.1") {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(data),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const post = (i: Identity, action: string, data: unknown, ip?: string) =>
  raw(action, request(i, action, data), ip);
// Every identity registers from its own address so the per-address limit is not hit.
const reg = (i: Identity) =>
  post(i, "register", { card: i.card }, "10.1." + (ipSeq >> 8) + "." + (ipSeq++ & 255));
async function person(name: string, handle?: string) {
  const i = handle
    ? await updateProfile(createIdentity(name), { name, handle })
    : createIdentity(name);
  assert.equal((await reg(i)).status, 200);
  return i;
}
async function mutual(a: Identity, b: Identity) {
  const add = async (x: Identity, y: Identity) => {
    const cur = new Set(globalThis.allowed.get(x.card.id) || []);
    cur.add(y.card.id);
    globalThis.allowed.set(x.card.id, [...cur]);
    assert.equal((await post(x, "allow", { senders: [...cur] })).status, 200);
  };
  await add(a, b);
  await add(b, a);
}
declare global {
  var allowed: Map<string, string[]>;
}
globalThis.allowed = new Map();

test("deep-audit regressions", async (t) => {
  try {
    for (let n = 0; n < 100 && !origin; n++)
      await new Promise((r) => setTimeout(r, 100));
    assert(origin, "relay did not start");

    await t.test("H1: one contact cannot permanently disable another user's messaging", async () => {
      const victim = await person("Victim"),
        mallory = await person("Mallory"),
        carol = await person("Carol");
      await mutual(victim, mallory);
      await mutual(victim, carol);
      const file = { name: "x.bin", type: "application/octet-stream", data: b64(new Uint8Array(262144)), size: 262144 };
      for (let n = 0; n < 30; n++)
        assert.equal(
          (await post(mallory, "send", { envelope: await encryptMessage(mallory, victim.card, { text: "", file }) })).status,
          200,
        );
      for (const [from, to] of [[victim, carol], [victim, victim], [carol, victim]] as const)
        assert.equal(
          (await post(from, "send", { envelope: await encryptMessage(from, to.card, { text: "still works" }) })).status,
          200,
        );
    });

    await t.test("H2: one address flooding the relay only throttles itself", async () => {
      const alice = await person("Flood bystander");
      let limited = 0;
      for (let n = 0; n < 450; n++)
        if ((await raw("login-info", {}, "203.0.113.66")).status === 429) limited++;
      assert(limited > 0, "flooding address is throttled");
      assert.equal((await post(alice, "sync", { after: 0 }, "198.51.100.7")).status, 200);
    });

    await t.test("H3: new identities are limited per address, not globally", async () => {
      const ip = "203.0.113.9",
        codes = [];
      for (let n = 0; n < 4; n++) {
        const i = createIdentity("Signup " + n);
        codes.push((await post(i, "register", { card: i.card }, ip)).status);
      }
      assert.deepEqual(codes, [200, 200, 200, 429]);
      assert.equal((await reg(createIdentity("Other address"))).status, 200);
    });

    await t.test("M1: people search does not return wallet links or signed cards", async () => {
      await person("Searchable Dana", "dana_fix");
      const eve = await person("Eve");
      const r = await post(eve, "people-search", { query: "dana" });
      assert.equal(r.body.people.length, 1);
      assert.deepEqual(Object.keys(r.body.people[0]).sort(), ["handle", "id", "name"]);
    });

    await t.test("M2: TURN credentials need a peer who accepts this caller", async () => {
      const a = await person("Caller"),
        b = await person("Callee"),
        x = await person("Stranger");
      assert.equal((await post(a, "rtc-config", {})).status, 403);
      await post(x, "dm-privacy", { closed: true });
      assert.equal((await post(a, "rtc-config", { peer: x.card.id })).status, 403);
      await mutual(a, b);
      assert.equal((await post(a, "rtc-config", { peer: b.card.id })).status, 200);
    });

    await t.test("M4: private channel owners can remove members; members can leave", async () => {
      const owner = await person("Channel owner"),
        m = await person("Member"),
        n2 = await person("Leaver");
      const ch = { id: crypto.randomUUID(), name: "Private", handle: "priv_fix", owner: owner.card.id, visibility: "private" as const };
      assert.equal((await post(owner, "channel-create", { ...ch, proof: sign(owner, channelBody(ch)) })).status, 200);
      for (const x of [m, n2]) {
        await post(x, "channel-follow", { channel: ch.id });
        assert.equal((await post(owner, "channel-member", { channel: ch.id, member: x.card.id, grant: sign(owner, accessBody(ch.id, x.card.id)) })).status, 200);
      }
      assert.equal((await post(owner, "channel-remove", { channel: ch.id, member: m.card.id, proof: "bad" })).status, 400);
      assert.equal((await post(owner, "channel-remove", { channel: ch.id, member: m.card.id, proof: sign(owner, revokeBody(ch.id, m.card.id)) })).status, 200);
      assert.equal((await post(n2, "channel-leave", { channel: ch.id })).status, 200);
      assert.equal((await post(m, "channel-feed", { channel: ch.id })).status, 403);
      assert.equal((await post(m, "channel-follow", { channel: ch.id })).body.state, "removed");
      const pid = crypto.randomUUID();
      const p = signedPost(owner, { id: pid, channel: ch.id, owner: owner.card.id, time: Date.now(), packets: [await encryptMessage(owner, owner.card, { text: "members only", channel: { id: ch.id, post: pid } })] });
      assert.equal((await post(owner, "channel-post", { channel: ch.id, post: p })).status, 200);
      const info = await post(owner, "channel-info", { channel: ch.id });
      assert.equal(info.body.members.find((x: any) => x.id === m.card.id).state, "removed");
    });

    await t.test("H5: relay-supplied channel visibility must match the owner signature", async () => {
      const owner = await person("Signer");
      const ch = { id: crypto.randomUUID(), name: "Secret", handle: "secret_fix", owner: owner.card.id, visibility: "private" as const };
      const signed = { ...ch, proof: sign(owner, channelBody(ch)), card: owner.card, count: 1 };
      await verifyChannel(signed);
      await assert.rejects(verifyChannel({ ...signed, visibility: "public" }), /signature/);
    });

    await t.test("M5/AUTH-01: password change, and known browsers survive a lockout", async () => {
      const id = await person("Login owner", "login_fix");
      const pw = "Correct horse battery 2026!",
        unlocked = await createVault({ identity: id, contacts: [{ card: id.card, verified: true }] }, pw);
      const salt = b64(crypto.getRandomValues(new Uint8Array(16))),
        token = await loginToken(pw, salt);
      assert.equal((await post(id, "account-enroll", { username: "login_fix", salt, token, vault: await packVault(unlocked) })).status, 200);
      const first = await raw("login", { username: "login_fix", token }, "192.0.2.1");
      assert.equal(first.status, 200);
      const device = first.body.device;
      for (let n = 0; n < 8; n++) await raw("login", { username: "login_fix", token: b64(new Uint8Array(32)) }, "192.0.2.66");
      assert.equal((await raw("login", { username: "login_fix", token }, "192.0.2.2")).status, 429);
      assert.equal((await raw("login", { username: "login_fix", token, device }, "192.0.2.1")).status, 200);
      const pw2 = "A different long passphrase 2026",
        next = await createVault(unlocked.profile, pw2),
        salt2 = b64(crypto.getRandomValues(new Uint8Array(16))),
        token2 = await loginToken(pw2, salt2);
      const vault2 = await packVault(next);
      assert.equal((await post(id, "account-password", { token: token2, salt: salt2, newToken: token2, vault: vault2, version: 1 })).status, 403);
      const ok = await post(id, "account-password", { token, salt: salt2, newToken: token2, vault: vault2, version: 1 });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.version, 2);
      assert.equal((await raw("login", { username: "login_fix", token: token2, device: ok.body.device }, "192.0.2.3")).status, 200);
      // The old device token no longer bypasses the shared limit, and the old password fails.
      assert.notEqual((await raw("login", { username: "login_fix", token, device }, "192.0.2.1")).status, 200);
    });

    await t.test("STATE-01: a stale device cannot overwrite a newer signed profile", async () => {
      const old = await person("Old name", "state_fix");
      await new Promise((r) => setTimeout(r, 5));
      const newer = await updateProfile(old, { name: "New name", handle: "state_fix" });
      assert.equal((await post(newer, "register", { card: newer.card })).status, 200);
      const stale = await post(old, "register", { card: old.card });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, "stale-card");
    });

    await t.test("VAULT-01: a 100-contact encrypted account can be saved", async () => {
      const id = await person("Busy", "busy_fix");
      const pw = "Another long passphrase 2026",
        u = await createVault({ identity: id, contacts: [{ card: id.card, verified: true }] }, pw);
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      assert.equal((await post(id, "account-enroll", { username: "busy_fix", salt, token: await loginToken(pw, salt), vault: await packVault(u) })).status, 200);
      const contacts = Array.from({ length: 100 }, (_, n) => ({ card: createIdentity("Contact " + n).card, verified: true }));
      const big = await packVault({ ...u, profile: { ...u.profile, contacts } });
      assert(big.cipher.length > 1000000);
      assert.equal((await post(id, "account-save", { vault: big, version: 1 })).status, 200);
    });

    await t.test("LIMIT-01, L4, L5: 8-member group, signed joins, batch commitments", async () => {
      const owner = await person("Group owner");
      const others = [];
      for (let n = 0; n < 7; n++) {
        const x = await person("Member " + n);
        await mutual(owner, x);
        others.push(x);
      }
      const manifest = createGroup(owner, "Eight", others.map((x) => x.card.id));
      assert.equal((await post(owner, "group-create", manifest)).status, 200);
      assert.equal((await post(others[0], "group-join", { room: manifest.id })).status, 400);
      for (const x of others)
        assert.equal((await post(x, "group-join", { room: manifest.id, proof: sign(x, memberStateBody(manifest.id, x.card.id, "active")) })).status, 200);
      const g = (await post(owner, "groups", {})).body.rooms.find((r: Group) => r.id === manifest.id) as Group;
      assert(g.members.filter((m) => m.id !== owner.card.id).every((m) => typeof m.proof === "string"));
      const batch = crypto.randomUUID();
      const file = { name: "a.bin", type: "application/octet-stream", data: b64(new Uint8Array(32768)), size: 32768 };
      const content = { text: "", file, group: { id: g.id, digest: groupDigest(g), batch, salt: groupSalt() } };
      const envelopes = await Promise.all([owner, ...others].map((x) => encryptMessage(owner, x.card, content)));
      const commit = groupCommit(content);
      assert.equal((await post(owner, "group-send", { room: g.id, batch, envelopes })).status, 400);
      const sent = await post(owner, "group-send", { room: g.id, batch, envelopes, commit, commitProof: sign(owner, batchBody(g.id, batch, commit)) });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      const item = (await post(others[0], "group-sync", { room: g.id, after: 0 })).body.messages[0];
      assert.equal(checkGroupCommit(owner.card, g.id, content, item.commit, item.commitProof), "checked");
      assert.throws(() => checkGroupCommit(owner.card, g.id, { ...content, text: "different" } as any, item.commit, item.commitProof));
      const leaver = others[6];
      assert.equal((await post(leaver, "group-leave", { room: g.id, proof: "forged" })).status, 400);
    });

    await t.test("L1: read receipts are deduplicated and self-receipts are refused", async () => {
      const a = await person("Reader"),
        b = await person("Writer");
      await mutual(a, b);
      const e = await encryptMessage(b, a.card, { text: "read me" });
      assert.equal((await post(b, "send", { envelope: e })).status, 200);
      const receipt = (peer: string, ids: string[]) => {
        const r = { reader: a.card.id, peer, ids, time: Date.now() };
        return { ...r, proof: sign(a, { domain: "quanto.read.v1", ...r }) };
      };
      const self = await encryptMessage(a, a.card, { text: "note" });
      assert.equal((await post(a, "send", { envelope: self })).status, 200);
      assert.equal((await post(a, "read", receipt(a.card.id, [self.id]))).status, 400);
      for (let n = 0; n < 3; n++)
        assert.equal((await post(a, "read", receipt(b.card.id, [e.id]))).status, 200);
      assert.equal((await post(b, "read-receipts", { after: 0 })).body.receipts.length, 1);
    });

    await t.test("L6: envelopes far from relay time are refused", async () => {
      const a = await person("Clock"),
        e = await encryptMessage(a, a.card, { text: "late" });
      const resigned = { ...e, time: Date.now() - 3600000 };
      // Re-sign with the shifted time so only freshness differs.
      const { signature: _s, ...body } = resigned;
      resigned.signature = sign(a, { domain: "quanto.envelope.v1", ...body });
      assert.equal((await post(a, "send", { envelope: resigned })).status, 400);
    });

    await t.test("L10: a request cannot choose its own signature domain", async () => {
      const a = await person("Domain");
      const body = { v: 1, id: a.card.id, action: "sync", nonce: crypto.randomUUID(), time: Date.now(), data: { after: 0 }, domain: "attacker.v1" };
      assert.equal((await raw("sync", { ...body, signature: sign(a, body) })).status, 401);
      assert.equal(verifyRequest(a.card, request(a, "sync", { after: 0 })), true);
    });

    await t.test("M3 helper: call-signal payloads are recognised", () => {
      assert.equal(isCallSignalText(JSON.stringify({ protocol: "quanto.call.v1", call: "x" })), true);
      assert.equal(isCallSignalText("hello"), false);
      assert.equal(hash("x").length, 64);
    });
  } finally {
    await new Promise<void>((r) => {
      proc.once("exit", () => r());
      proc.kill("SIGTERM");
    });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a replayed join after a seen signed leave is ignored (group)", () => {
  const owner = createIdentity("Owner"), m = createIdentity("Member");
  const room = "r-" + crypto.randomUUID();
  const join = sign(m, memberStateBody(room, m.card.id, "active"));
  const leave = sign(m, memberStateBody(room, m.card.id, "left"));
  const g = (state: "active" | "left", proof: string) =>
    ({ id: room, owner: owner.card.id, members: [{ id: owner.card.id, state: "active", proof: null }, { id: m.card.id, state, proof }] }) as any;
  const cards = [owner.card, m.card];
  assert.deepEqual(activeMembers(g("active", join), cards).length, 2);
  assert.deepEqual(activeMembers(g("left", leave), cards), [owner.card.id]);
  assert.deepEqual(activeMembers(g("active", join), cards), [owner.card.id]);
});
test("a forged leave does not remove a member", () => {
  const owner = createIdentity("Owner"), m = createIdentity("Member");
  const room = "r-" + crypto.randomUUID();
  const forged = sign(owner, memberStateBody(room, m.card.id, "left"));
  const join = sign(m, memberStateBody(room, m.card.id, "active"));
  const cards = [owner.card, m.card];
  activeMembers({ id: room, owner: owner.card.id, members: [{ id: owner.card.id, state: "active", proof: null }, { id: m.card.id, state: "left", proof: forged }] } as any, cards);
  assert.equal(activeMembers({ id: room, owner: owner.card.id, members: [{ id: owner.card.id, state: "active", proof: null }, { id: m.card.id, state: "active", proof: join }] } as any, cards).length, 2);
});
