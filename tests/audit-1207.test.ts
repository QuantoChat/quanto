// Regression tests for the 2026-12-07 relay audit (audits/2026-12-07/server/REPORT.md).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  createIdentity,
  updateProfile,
  createVault,
  packVault,
  encryptMessage,
  request,
  sign,
  b64,
  type Identity,
} from "../src/crypto.ts";
import { createGroup, memberStateBody } from "../src/social.ts";
import { channelBody, revokeBody } from "../src/channelProtocol.ts";
import { loginToken } from "../src/account.ts";
import {
  BLOB_CHUNK,
  BLOB_CIPHER_CHUNK,
  blobChunks,
  blobCipherBytes,
} from "../src/fileRef.ts";
import { clientIp, addressBucket } from "../server/net.ts";
import { waitFor, wake, WAIT_LIMITS } from "../server/extras.ts";
import { socialSchema, socialSweep } from "../server/social.ts";
import { createPush, loadVapid, pushSchema, validEndpoint } from "../server/push.ts";
import { BlobStore, blobConfig } from "../server/blobs.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), "quanto-audit1207-"));
const dbPath = join(dir, "relay.sqlite");

// Fake chain node for chain-rpc.
const node = createServer((req, res) => {
  req.resume();
  req.on("end", () =>
    res
      .setHeader("content-type", "application/json")
      .end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x10" })),
  );
});
await new Promise<void>((r) => node.listen(0, "127.0.0.1", () => r()));
const nodeUrl = "http://127.0.0.1:" + (node.address() as any).port;

const proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
  env: {
    ...process.env,
    PORT: "0",
    QUANTO_DB: dbPath,
    QUANTO_BLOBS: join(dir, "blobs"),
    QUANTO_NEW_IDS_PER_IP_HOUR: "100000",
    QUANTO_NEW_IDS_PER_MINUTE: "100000",
    QUANTO_NEW_CHATS_PER_DAY: "3",
    QUANTO_AUTH_FAIL_PER_MINUTE: "10",
    QUANTO_VERIFY_BYTES_PER_IP_MINUTE: "4000000",
    QUANTO_LARGE_BODIES_PER_IP: "3",
    QUANTO_REQUEST_TIMEOUT_MS: "2000",
    QUANTO_HEADERS_TIMEOUT_MS: "1500",
    QUANTO_SCHEDULED_SENDER_BYTES: "1500000",
    QUANTO_SCHEDULED_TOTAL_BYTES: "2000000",
    QUANTO_GROUPS_PER_DAY: "5",
    QUANTO_SIGNALS_PER_PAIR: "5",
    QUANTO_SIGNALS_PER_SENDER: "12",
    QUANTO_CHANNEL_FOLLOWERS: "3",
    QUANTO_CHANNEL_PENDING: "2",
    QUANTO_RPC_PER_IP_MINUTE: "20",
    QUANTO_RPC_BASE: nodeUrl,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let origin = "";
proc.stdout!.on("data", (x) => {
  const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
  if (m) origin = m[0];
});
test.before(async () => {
  for (let n = 0; !origin && n < 400; n++) await sleep(50);
  assert.ok(origin, "relay started");
});
test.after(async () => {
  if (proc.exitCode === null)
    await new Promise<void>((r) => {
      proc.once("exit", () => r());
      proc.kill("SIGTERM");
    });
  node.close();
  rmSync(dir, { recursive: true, force: true });
});

async function raw(action: string, data: unknown, ip = "10.0.0.1") {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: typeof data === "string" ? data : JSON.stringify(data),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
const post = (
  i: Identity,
  action: string,
  data: unknown,
  ip?: string,
  mutate?: (x: any) => void,
) => {
  const body: any = request(i, action, data);
  mutate?.(body);
  return raw(action, body, ip);
};
let ipSeq = 0;
const freshIp = () => "10.7." + (ipSeq >> 8) + "." + (ipSeq++ & 255);
async function person(name: string, handle?: string) {
  const i = handle
    ? await updateProfile(createIdentity(name), { name, handle })
    : createIdentity(name);
  assert.equal((await post(i, "register", { card: i.card }, freshIp())).status, 200);
  return i;
}
const allowedBy = new Map<string, Set<string>>();
async function mutual(a: Identity, b: Identity) {
  for (const [x, y] of [
    [a, b],
    [b, a],
  ]) {
    const set = allowedBy.get(x.card.id) || new Set<string>();
    set.add(y.card.id);
    allowedBy.set(x.card.id, set);
    assert.equal((await post(x, "allow", { senders: [...set] })).status, 200);
  }
}
const rw = () => new DatabaseSync(dbPath);
const count = (db: DatabaseSync, sql: string, ...args: string[]) =>
  (db.prepare(sql).get(...args) as { n: number }).n;
const ro = () => new DatabaseSync(dbPath, { readOnly: true });
const join_ = (x: Identity, room: string) =>
  post(x, "group-join", {
    room,
    proof: sign(x, memberStateBody(room, x.card.id, "active")),
  });
const leave = (x: Identity, room: string) =>
  post(x, "group-leave", {
    room,
    proof: sign(x, memberStateBody(room, x.card.id, "left")),
  });
const fileContent = (n: number) => ({
  text: "",
  file: {
    name: "a.bin",
    type: "application/octet-stream",
    data: b64(randomBytes(n)),
    size: n,
  },
});

test("H2: client address is the right-most X-Forwarded-For entry, only from Caddy on 127.0.0.1", () => {
  const req = (peer: string, xff?: string | string[]) =>
    ({ socket: { remoteAddress: peer }, headers: xff === undefined ? {} : { "x-forwarded-for": xff } }) as any;
  assert.equal(clientIp(req("127.0.0.1", "203.0.113.9")), "203.0.113.9");
  // Client-supplied entries to the left of Caddy's are ignored.
  assert.equal(clientIp(req("127.0.0.1", "1.1.1.1, 203.0.113.9")), "203.0.113.9");
  assert.equal(clientIp(req("127.0.0.1", ["1.1.1.1", "203.0.113.9"])), "203.0.113.9");
  assert.equal(clientIp(req("::ffff:127.0.0.1", "203.0.113.9")), "203.0.113.9");
  // Any other peer is the client itself; its header is not trusted.
  assert.equal(clientIp(req("198.51.100.4", "203.0.113.9")), "198.51.100.4");
  assert.equal(clientIp(req("::1", "203.0.113.9")), "0:0:0:0::/64");
  assert.equal(clientIp(req("127.0.0.2", "203.0.113.9")), "127.0.0.2");
  // Loopback without the header: a local tool.
  assert.equal(clientIp(req("127.0.0.1")), "127.0.0.1");
  assert.equal(clientIp(req("127.0.0.1", "not-an-ip")), "invalid");
  assert.equal(clientIp(req("127.0.0.1", "203.0.113.9, ")), "203.0.113.9");
  // IPv6 clients are grouped by /64; mapped IPv4 is plain IPv4.
  assert.equal(clientIp(req("127.0.0.1", "2001:db8:1:2:3:4:5:6")), "2001:db8:1:2::/64");
  assert.equal(addressBucket("2001:db8:1:2::9"), "2001:db8:1:2::/64");
  assert.equal(addressBucket("::ffff:192.0.2.1"), "192.0.2.1");
});

test("H2: failed signatures lock only the (address, identity) pair", async () => {
  const v = await person("Victim"),
    o = await person("Other"),
    bad = request(o, "sync", { after: 0 }).signature;
  const ip = "198.51.100.7";
  for (let n = 0; n < 10; n++)
    assert.equal((await post(v, "sync", { after: 0 }, ip, (x) => (x.signature = bad))).status, 401);
  assert.equal((await post(v, "sync", { after: 0 }, ip, (x) => (x.signature = bad))).status, 429);
  assert.equal((await post(v, "sync", { after: 0 }, ip)).status, 429, "that pair is locked");
  assert.equal((await post(o, "sync", { after: 0 }, ip)).status, 200, "same address, other identity");
  assert.equal((await post(v, "sync", { after: 0 }, "198.51.100.8")).status, 200, "same identity, other address");
  assert.equal((await raw("login-info", { username: "anyone_here" }, ip)).status, 200, "no address-wide lockout");
});

test("H2: a known device is exempt from the per-address login bucket", async () => {
  const id = await person("Login owner", "login_aud");
  const pw = "Correct horse battery 2026!",
    vault = await createVault({ identity: id, contacts: [{ card: id.card, verified: true }] }, pw);
  const salt = b64(crypto.getRandomValues(new Uint8Array(16))),
    token = await loginToken(pw, salt);
  assert.equal((await post(id, "account-enroll", { username: "login_aud", salt, token, vault: await packVault(vault) })).status, 200);
  const first = await raw("login", { username: "login_aud", token }, "192.0.2.10");
  assert.equal(first.status, 200);
  const shared = "192.0.2.11";
  for (let n = 0; n < 30; n++)
    await raw("login", { username: "guess_" + n, token: b64(new Uint8Array(32)) }, shared);
  assert.equal((await raw("login", { username: "login_aud", token }, shared)).status, 429, "unknown browsers still limited");
  assert.equal((await raw("login", { username: "login_aud", token, device: first.body.device }, shared)).status, 200);
});

test("H1: replayed requests are refused before signature work and count as failures", async () => {
  const a = await person("Replayer"),
    b = await person("Replay target");
  await mutual(a, b);
  // About 290 KB: 12 copies stay inside this relay's 4 MB/min body budget, so every status
  // below comes from the nonce check and the failure count.
  const e = await encryptMessage(a, b.card, fileContent(80000));
  const body = JSON.stringify(request(a, "send", { envelope: e }));
  assert.ok(body.length > 250000 && body.length < 330000, String(body.length));
  const ip = "198.51.100.20";
  assert.equal((await raw("send", body, ip)).status, 200);
  for (let n = 0; n < 10; n++) assert.equal((await raw("send", body, ip)).status, 409);
  assert.equal((await raw("send", body, ip)).status, 429, "replays lock the pair");
});

test("H1: per-action body limits and a per-address signed-bytes budget", async () => {
  const a = await person("Body sizes");
  const pad = "x".repeat(100 * 1024);
  assert.equal((await post(a, "sync", { after: 0, pad }, "198.51.100.30")).status, 413);
  assert.equal((await post(a, "signal", { pad }, "198.51.100.30")).status, 413);
  assert.equal((await post(a, "no-such-action", { pad }, "198.51.100.30")).status, 413);
  assert.notEqual((await post(a, "send", { pad: "x".repeat(900 * 1024) }, "198.51.100.30")).status, 413);
  // 4 MB of signed bytes per address per minute in this relay.
  const big = "x".repeat(900 * 1024),
    ids = await Promise.all([1, 2, 3, 4, 5].map((n) => person("Verify " + n))),
    bad = request(a, "send", {}).signature,
    got: number[] = [];
  for (const i of ids)
    got.push((await post(i, "send", { pad: big }, "198.51.100.31", (x) => (x.signature = bad))).status);
  assert.deepEqual(got, [401, 401, 401, 401, 429]);
  assert.equal((await post(ids[0], "send", { pad: big }, "198.51.100.32", (x) => (x.signature = bad))).status, 401);
});

/** Sends headers and part of a body, then stalls. Resolves with what the relay did and when. */
function stalled(path: string, ip: string, length = 1000000) {
  const port = Number(new URL(origin).port),
    t0 = Date.now(),
    s = connect(port, "127.0.0.1");
  let data = "";
  const done = new Promise<{ ms: number; data: string }>((resolve) => {
    s.on("data", (x) => (data += x.toString()));
    s.on("close", () => resolve({ ms: Date.now() - t0, data }));
    s.on("error", () => {});
  });
  s.write(
    `POST ${path} HTTP/1.1\r\nHost: relay\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\nX-Forwarded-For: ${ip}\r\n\r\n{"pad":"`,
  );
  return { s, done };
}

test("H5: slow bodies are cut off at the request timeout; long-polls still wait", async () => {
  const slow = stalled("/api/send", "203.0.113.50");
  const r = await slow.done;
  assert.ok(r.ms >= 1500 && r.ms < 6000, "closed after " + r.ms + " ms");
  assert.match(r.data, /^HTTP\/1\.1 408/);
  // Few large bodies at once per address.
  const held = [1, 2, 3].map(() => stalled("/api/send", "203.0.113.51"));
  await sleep(200);
  const a = await person("Large bodies");
  assert.equal((await post(a, "send", {}, "203.0.113.51")).status, 429);
  assert.equal((await post(a, "sync", { after: 0 }, "203.0.113.51")).status, 200, "small requests unaffected");
  for (const h of held) h.s.destroy();
  await sleep(200);
  assert.notEqual((await post(a, "send", {}, "203.0.113.51")).status, 429);
  // A long-poll longer than the request timeout still completes normally.
  const t0 = Date.now(),
    w = await post(a, "sync", { after: 0, wait: 4000 }, "203.0.113.52");
  assert.equal(w.status, 200);
  assert.ok(Date.now() - t0 >= 3800, "waited " + (Date.now() - t0) + " ms");
});

test("H4: scheduled messages have per-sender and relay-wide byte caps", async () => {
  const [a, b, c, to] = await Promise.all(["Sched A", "Sched B", "Sched C", "Sched to"].map((n) => person(n)));
  // Envelopes of about 590 KB: 2 fit the 1.5 MB sender quota, 4 exceed the 2 MB relay cap.
  let n = 150000;
  const make = async (from: Identity, at: number) => {
    for (;;) {
      const e = await encryptMessage(from, to.card, fileContent(n), at);
      const p = JSON.stringify({ envelope: e }).length;
      if (p >= 540000 && p <= 640000) return { e, p };
      n = Math.round((n * 590000) / p);
    }
  };
  const base = Date.now() + 120000;
  const a1 = await make(a, base + 1000),
    a2 = await make(a, base + 2000),
    a3 = await make(a, base + 3000);
  assert.equal((await post(a, "schedule", { envelope: a1.e, at: a1.e.time })).status, 200);
  assert.equal((await post(a, "schedule", { envelope: a2.e, at: a2.e.time })).status, 200);
  assert.equal((await post(a, "schedule", { envelope: a3.e, at: a3.e.time })).status, 413, "sender quota");
  const b1 = await make(b, base + 1000),
    c1 = await make(c, base + 1000);
  assert.equal((await post(b, "schedule", { envelope: b1.e, at: b1.e.time })).status, 200);
  assert.equal((await post(c, "schedule", { envelope: c1.e, at: c1.e.time })).status, 200);
  // Over the relay cap, the largest scheduler (a) lost its furthest-out item.
  assert.deepEqual((await post(a, "scheduled", {})).body.items.map((x: any) => x.id), [a1.e.id]);
  assert.equal((await post(b, "scheduled", {})).body.items.length, 1);
  assert.equal((await post(c, "scheduled", {})).body.items.length, 1);
  const db = ro();
  assert.ok((db.prepare("SELECT sum(size) AS s FROM scheduled").get() as any).s <= 2000000);
  db.close();
});

test("H3: groups nobody is active in are deleted; per-identity creation quota; no global caps", async () => {
  const a = await person("Group A"),
    b = await person("Group B");
  await mutual(a, b);
  const g = createGroup(a, "Leaving", [b.card.id]);
  assert.equal((await post(a, "group-create", g)).status, 200);
  assert.equal((await join_(b, g.id)).status, 200);
  assert.equal((await leave(a, g.id)).status, 200);
  const db = ro();
  const exists = (room: string) => !!db.prepare("SELECT 1 FROM rooms WHERE id=?").get(room);
  assert.equal(exists(g.id), true, "b is still active");
  const last = await leave(b, g.id);
  assert.equal(last.status, 200);
  assert.equal(last.body.deleted, true);
  assert.equal(exists(g.id), false);
  assert.equal(count(db, "SELECT count(*) AS n FROM room_members WHERE room=?", g.id), 0);
  // Only an invitation left: also deleted.
  const h = createGroup(a, "Invite only", [b.card.id]);
  assert.equal((await post(a, "group-create", h)).status, 200);
  assert.equal((await leave(a, h.id)).status, 200);
  assert.equal(exists(h.id), false);
  // Per-identity daily creation quota (5 here) instead of a relay-wide room count.
  const maker = await person("Group maker"),
    friend = await person("Group friend");
  await mutual(maker, friend);
  const w = rw();
  const ins = w.prepare("INSERT INTO rooms(id,name,owner,created,proof) VALUES(?,?,?,?,?)");
  for (let n = 0; n < 3100; n++) ins.run(crypto.randomUUID(), "filler", "f".repeat(64), Date.now(), "x");
  w.close();
  for (let n = 0; n < 5; n++)
    assert.equal((await post(maker, "group-create", createGroup(maker, "G" + n, [friend.card.id]))).status, 200);
  assert.equal((await post(maker, "group-create", createGroup(maker, "G6", [friend.card.id]))).status, 429);
  db.close();
});

test("H3: channels have no relay-wide cap and owners can delete them", async () => {
  const owner = await person("Channel owner"),
    other = await person("Channel other");
  const w = rw();
  const ins = w.prepare("INSERT INTO channels(id,handle,owner,body) VALUES(?,?,?,?)");
  for (let n = 0; n < 1100; n++) ins.run(crypto.randomUUID(), "filler_" + n, "f".repeat(64), "{}");
  w.close();
  const ch = { id: crypto.randomUUID(), name: "Doomed", handle: "doomed_aud", owner: owner.card.id, visibility: "public" as const };
  assert.equal((await post(owner, "channel-create", { ...ch, proof: sign(owner, channelBody(ch)) })).status, 200);
  assert.equal((await post(other, "channel-follow", { channel: ch.id })).status, 200);
  assert.equal((await post(other, "channel-delete", { channel: ch.id })).status, 403);
  assert.equal((await post(owner, "channel-delete", { channel: ch.id })).status, 200);
  assert.equal((await post(other, "channel-info", { channel: ch.id })).status, 404);
  const db = ro();
  assert.equal(count(db, "SELECT count(*) AS n FROM channel_members WHERE channel=?", ch.id), 0);
  db.close();
  // The handle is free again.
  const again = { ...ch, id: crypto.randomUUID() };
  assert.equal((await post(owner, "channel-create", { ...again, proof: sign(owner, channelBody(again)) })).status, 200);
});

test("M1: call signals are capped per (sender, recipient); blocking purges them", async () => {
  const [v, c, s, x1, x2] = await Promise.all(["Callee", "Contact", "Spammer", "X1", "X2"].map((n) => person(n)));
  await mutual(v, c);
  const signal = async (from: Identity, to: Identity) =>
    (await post(from, "signal", { envelope: await encryptMessage(from, to.card, { text: "offer" }) })).status;
  for (let n = 0; n < 5; n++) assert.equal(await signal(s, v), 200);
  assert.equal(await signal(s, v), 429, "pair cap");
  assert.equal(await signal(c, v), 200, "a contact can still call");
  for (let n = 0; n < 5; n++) assert.equal(await signal(s, x1), 200);
  assert.equal(await signal(s, x2), 200);
  assert.equal(await signal(s, x2), 200);
  assert.equal(await signal(s, x2), 429, "sender cap (12)");
  assert.equal((await post(v, "block", { sender: s.card.id, blocked: true })).status, 200);
  const db = ro();
  const pending = (from: Identity) =>
    count(db, "SELECT count(*) AS n FROM signals WHERE sender=? AND recipient=?", from.card.id, v.card.id);
  assert.equal(pending(s), 0);
  assert.equal(pending(c), 1);
  db.close();
});

test("M2: invitations do not count toward the group limit; stranger invites spend new-chat slots", async () => {
  const v = await person("Invitee"),
    d = await person("Invitee contact");
  await mutual(v, d);
  const w = rw();
  const ins = w.prepare("INSERT INTO room_members(room,identity,state,since) VALUES(?,?,?,?)");
  for (let n = 0; n < 30; n++) ins.run(crypto.randomUUID(), v.card.id, "invited", Date.now());
  const full = await person("Thirty groups");
  for (let n = 0; n < 30; n++) ins.run(crypto.randomUUID(), full.card.id, "active", Date.now());
  w.close();
  assert.equal((await post(v, "group-create", createGroup(v, "Mine", [d.card.id]))).status, 200);
  const theirs = createGroup(d, "Theirs", [v.card.id, full.card.id]);
  assert.equal((await post(d, "group-create", theirs)).status, 200, "invitations to full members are fine");
  assert.equal((await join_(v, theirs.id)).status, 200);
  assert.equal((await join_(full, theirs.id)).status, 507, "accepting checks the limit");
  // QUANTO_NEW_CHATS_PER_DAY=3 here: a stranger may invite 3 strangers, not 4.
  const s = await person("Inviter");
  const targets = await Promise.all([1, 2, 3, 4].map((n) => person("Target " + n)));
  for (const t of targets.slice(0, 3))
    assert.equal((await post(s, "group-create", createGroup(s, "Hi", [t.card.id]))).status, 200);
  assert.equal((await post(s, "group-create", createGroup(s, "Hi", [targets[3].card.id]))).status, 429);
});

test("M2/H3: the sweep expires old invitations and deletes emptied groups", () => {
  const db = new DatabaseSync(":memory:");
  socialSchema(db);
  const old = Date.now() - 31 * 86400000;
  const room = (id: string) =>
    db.prepare("INSERT INTO rooms(id,name,owner,created,proof) VALUES(?,?,?,?,?)").run(id, "r", "o", 0, "p");
  const member = (r: string, who: string, state: string, since: number) =>
    db.prepare("INSERT INTO room_members(room,identity,state,since) VALUES(?,?,?,?)").run(r, who, state, since);
  room("live");
  member("live", "a", "active", old);
  member("live", "b", "invited", old);
  member("live", "c", "invited", Date.now());
  room("abandoned");
  member("abandoned", "a", "left", old);
  member("abandoned", "b", "invited", Date.now());
  socialSweep(db);
  const ids = (sql: string) => (db.prepare(sql).all() as any[]).map((r) => Object.values(r).join(":"));
  assert.deepEqual(ids("SELECT id FROM rooms"), ["live"]);
  assert.deepEqual(ids("SELECT room,identity FROM room_members ORDER BY identity"), ["live:a", "live:c"]);
});

test("M4: unfinished uploads never evict finished files", () => {
  const db = new DatabaseSync(":memory:");
  const s = new BlobStore(db, {
    ...blobConfig({}),
    dir: join(dir, "blob-unit"),
    maxFile: 3 * BLOB_CHUNK,
    senderBytes: 4 * BLOB_CIPHER_CHUNK,
    totalBytes: 8 * BLOB_CIPHER_CHUNK,
    pendingTotal: 3 * BLOB_CIPHER_CHUNK,
    diskReserve: 0,
  });
  const shaped = (plain: number) => {
    const total = blobChunks(plain),
      bytes = blobCipherBytes(plain);
    return {
      total,
      bytes,
      parts: Array.from({ length: total }, (_, i) =>
        randomBytes(i < total - 1 ? BLOB_CIPHER_CHUNK : bytes - (total - 1) * BLOB_CIPHER_CHUNK),
      ),
    };
  };
  const put = (who: string, id: string, f: ReturnType<typeof shaped>, i: number) =>
    s.put(who, { id, index: i, total: f.total, bytes: f.bytes, digest: createHash("sha256").update(f.parts[i]).digest("hex") }, f.parts[i].toString("base64"));
  const victim = "a".repeat(64),
    file = "1".repeat(32),
    f = shaped(3 * BLOB_CHUNK);
  for (let i = 0; i < 3; i++) assert.equal(put(victim, file, f, i).status, 200);
  assert.equal(s.done(victim, { id: file }).status, 200);
  // Six sybils each start a 3-chunk upload and send one chunk.
  const sybils = [1, 2, 3, 4, 5, 6].map((n) => ({ who: String(n).repeat(64), id: String(n + 1).repeat(32), f: shaped(3 * BLOB_CHUNK) }));
  for (const x of sybils) assert.equal(put(x.who, x.id, x.f, 0).status, 200);
  assert.equal(s.get("b".repeat(64), { id: file, index: 0 }).status, 200, "finished file kept");
  const pending = (db.prepare("SELECT coalesce(sum(min(received*?,size)),0) AS b FROM blobs WHERE done IS NULL").get(BLOB_CIPHER_CHUNK) as any).b;
  assert.ok(pending <= 3 * BLOB_CIPHER_CHUNK, "pending pool bounded: " + pending);
  // Older pending uploads made room; their next chunk reports them gone.
  const gone = sybils.filter((x) => !db.prepare("SELECT 1 FROM blobs WHERE id=?").get(x.id));
  assert.equal(gone.length, 3);
  assert.equal(put(gone[0].who, gone[0].id, gone[0].f, 1).status, 404);
});

function vapidEnv() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as { d: string; x: string; y: string };
  return {
    QUANTO_VAPID_PUBLIC: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url"),
    QUANTO_VAPID_PRIVATE: jwk.d,
    QUANTO_VAPID_SUBJECT: "mailto:ops@quanto.test",
  };
}
function pushHarness(fetcher: typeof fetch) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY, card TEXT)");
  pushSchema(db);
  const push = createPush(db, { vapid: loadVapid(vapidEnv()), fetch: fetcher, windowMs: 50 });
  const sub = (owner: string, endpoint: string) =>
    db.prepare("INSERT INTO push_subs(endpoint,owner,created,seen) VALUES(?,?,?,?)").run(endpoint, owner, Date.now(), Date.now());
  return { push, sub };
}

test("M5: push endpoints are exact push hosts and redirects are never followed", async () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/x",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://web.push.apple.com/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
  ])
    assert.equal(validEndpoint(ok), true, ok);
  for (const bad of [
    "https://storage.googleapis.com/bucket/x",
    "https://www.googleapis.com/x",
    "https://push.services.mozilla.com/x",
    "https://evil.mozilla.com/x",
    "https://api.push.apple.com/x",
    "https://a.b.notify.windows.com/x",
    "https://notify.windows.com/x",
  ])
    assert.equal(validEndpoint(bad), false, bad);
  let hits = 0;
  const target: Server = createServer((req, res) => {
    hits++;
    res.end();
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", () => r()));
  const hop: Server = createServer((req, res) => {
    res.writeHead(307, { location: "http://127.0.0.1:" + (target.address() as any).port + "/stop" }).end();
  });
  await new Promise<void>((r) => hop.listen(0, "127.0.0.1", () => r()));
  const inits: RequestInit[] = [];
  // The push host name is mapped to a loopback server that answers 307.
  const { push, sub } = pushHarness(((url: any, init: any) => {
    inits.push(init);
    return globalThis.fetch("http://127.0.0.1:" + (hop.address() as any).port + "/push", init);
  }) as typeof fetch);
  sub("c".repeat(64), "https://fcm.googleapis.com/fcm/send/redirected");
  push.notify(["c".repeat(64)], "d".repeat(64), "message");
  await sleep(500);
  push.stop();
  target.close();
  hop.close();
  assert.equal(inits.length, 1);
  assert.equal(inits[0].redirect, "error");
  assert.equal(hits, 0, "the redirect target was never reached");
});

test("L6: the VAPID token cache is bounded", async () => {
  let calls = 0;
  const { push, sub } = pushHarness((async () => {
    calls++;
    return new Response(null, { status: 201 });
  }) as typeof fetch);
  for (let n = 0; n < 80; n++) sub(n.toString(16).padStart(64, "0"), `https://wns2-h${n}.notify.windows.com/w/?token=x`);
  for (let n = 0; n < 80; n++) push.notify([n.toString(16).padStart(64, "0")], "e".repeat(64), "message");
  for (let n = 0; n < 100 && calls < 80; n++) await sleep(20);
  push.stop();
  assert.equal(calls, 80);
  assert.ok(push.tokenCount() <= 64, "tokens cached: " + push.tokenCount());
});

test("L2: chain lookups are limited per address below the relay-wide limit", async () => {
  const ids = await Promise.all([1, 2, 3, 4, 5].map((n) => person("Rpc " + n)));
  const rd = { chain: "base", method: "eth_blockNumber", params: [] };
  let limited = 0;
  for (const i of ids)
    for (let n = 0; n < 5; n++)
      if ((await post(i, "chain-rpc", rd, "192.0.2.80")).status === 429) limited++;
  assert.equal(limited, 5, "25 lookups from one address, 20 allowed");
  const other = await post(ids[0], "chain-rpc", rd, "192.0.2.81");
  assert.equal(other.status, 200);
  assert.equal(other.body.result, "0x10");
});

test("L3: long-poll slots are per (key, identity)", async () => {
  const quick = (p: Promise<void>, ms = 100) =>
    Promise.race([p.then(() => true), sleep(ms).then(() => false)]);
  const key = "r:audit-room",
    mine = Array.from({ length: WAIT_LIMITS.perKeyIdentity }, () => waitFor(key, 5000, undefined, "m1"));
  assert.equal(await quick(waitFor(key, 5000, undefined, "m1")), true, "m1's extra wait returns at once");
  const other = waitFor(key, 5000, undefined, "m2");
  assert.equal(await quick(other), false, "m2 still gets a slot");
  wake(key);
  assert.equal(await quick(Promise.all([...mine, other]).then(() => {})), true);
});

test("L4: typing reaches someone only after they accepted the sender", async () => {
  const v = await person("Typing target"),
    s = await person("Typing stranger");
  const typing = async () => (await post(v, "sync", { after: 0 })).body.typing as string[];
  assert.equal((await post(s, "typing", { to: v.card.id })).status, 200);
  assert.deepEqual(await typing(), []);
  const hello = await encryptMessage(v, s.card, { text: "hi" });
  assert.equal((await post(v, "send", { envelope: hello })).status, 200);
  await post(s, "typing", { to: v.card.id });
  assert.deepEqual(await typing(), [s.card.id]);
});

test("L5: follower slots count only active followers; pending requests have their own cap", async () => {
  const [o, f1, f2, f3] = await Promise.all(["Pub owner", "F1", "F2", "F3"].map((n) => person(n)));
  const ch = { id: crypto.randomUUID(), name: "Pub", handle: "pub_aud", owner: o.card.id, visibility: "public" as const };
  assert.equal((await post(o, "channel-create", { ...ch, proof: sign(o, channelBody(ch)) })).status, 200);
  assert.equal((await post(f1, "channel-follow", { channel: ch.id })).status, 200);
  assert.equal((await post(f2, "channel-follow", { channel: ch.id })).status, 200);
  assert.equal((await post(f3, "channel-follow", { channel: ch.id })).status, 507, "3 active incl. owner");
  assert.equal((await post(f1, "channel-leave", { channel: ch.id })).status, 200);
  assert.equal((await post(f3, "channel-follow", { channel: ch.id })).status, 200);
  const [po, r1, r2, r3] = await Promise.all(["Priv owner", "R1", "R2", "R3"].map((n) => person(n)));
  const pc = { id: crypto.randomUUID(), name: "Priv", handle: "priv_aud", owner: po.card.id, visibility: "private" as const };
  assert.equal((await post(po, "channel-create", { ...pc, proof: sign(po, channelBody(pc)) })).status, 200);
  assert.equal((await post(r1, "channel-follow", { channel: pc.id })).body.state, "pending");
  assert.equal((await post(r2, "channel-follow", { channel: pc.id })).body.state, "pending");
  assert.equal((await post(r3, "channel-follow", { channel: pc.id })).status, 507);
  assert.equal((await post(po, "channel-remove", { channel: pc.id, member: r1.card.id, proof: sign(po, revokeBody(pc.id, r1.card.id)) })).status, 200);
  assert.equal((await post(r3, "channel-follow", { channel: pc.id })).body.state, "pending", "removed rows free the slot");
});

test("L7: running byte totals match the stored rows", async () => {
  // Exercise a delete path the counters must see (clear-chat).
  const a = await person("Totals A"),
    b = await person("Totals B");
  await mutual(a, b);
  for (let n = 0; n < 3; n++)
    assert.equal((await post(a, "send", { envelope: await encryptMessage(a, b.card, { text: "m" + n }) })).status, 200);
  assert.equal((await post(a, "clear-chat", { peer: b.card.id })).status, 200);
  const db = ro();
  for (const t of ["messages", "room_messages", "channel_posts", "scheduled"]) {
    const actual = (db.prepare(`SELECT coalesce(sum(size),0) AS s FROM ${t}`).get() as any).s;
    const counted = (db.prepare("SELECT bytes FROM table_bytes WHERE tbl=?").get(t) as any)?.bytes ?? 0;
    assert.equal(counted, actual, t);
    const per = db.prepare(`SELECT sender, sum(size) AS s FROM ${t} WHERE sender IS NOT NULL GROUP BY sender HAVING sum(size)>0 ORDER BY sender`).all() as any[];
    const kept = db.prepare("SELECT sender, bytes AS s FROM sender_bytes WHERE tbl=? ORDER BY sender").all(t) as any[];
    assert.deepEqual(kept.map((r) => [r.sender, r.s]), per.map((r) => [r.sender, r.s]), t + " per sender");
  }
  assert.ok((db.prepare("SELECT bytes FROM table_bytes WHERE tbl='messages'").get() as any).bytes > 0);
  db.close();
});
