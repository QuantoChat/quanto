import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createIdentity,
  encryptMessage,
  decryptMessage,
  request,
  validateContent,
  type Identity,
  type Content,
  type Envelope,
} from "../src/crypto.ts";
import { fold } from "../src/features.ts";

const dir = mkdtempSync(join(tmpdir(), "quanto-features-")),
  dbPath = join(dir, "relay.sqlite");
let origin = "";
let proc: ReturnType<typeof spawn>;
async function post(i: Identity, action: string, data: unknown) {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request(i, action, data)),
  });
  return { status: r.status, body: await r.json() };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let a: Identity, b: Identity, c: Identity;
test.before(async () => {
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      QUANTO_NEW_IDS_PER_IP_HOUR: "100000",
      QUANTO_DB: dbPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (x) => {
    const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (m) origin = m[0];
  });
  for (let n = 0; n < 100 && !origin; n++) await sleep(100);
  for (let n = 0; n < 50; n++) {
    try {
      if ((await fetch(origin + "/api/ready")).ok) break;
    } catch {}
    await sleep(100);
  }
  a = createIdentity("Ada");
  b = createIdentity("Bo");
  c = createIdentity("Cy");
  for (const i of [a, b, c])
    assert.equal((await post(i, "register", { card: i.card })).status, 200);
  // a <-> b mutual contacts; c added by nobody.
  assert.equal((await post(a, "allow", { senders: [b.card.id] })).status, 200);
  assert.equal((await post(b, "allow", { senders: [a.card.id] })).status, 200);
});
test.after(() => {
  proc.kill();
  rmSync(dir, { recursive: true, force: true });
});
async function inbox(i: Identity) {
  const r = await post(i, "sync", { after: 0 });
  return r.body as { messages: { envelope: Envelope }[]; typing: string[] };
}

test("content validation accepts feature fields and rejects bad ones", () => {
  const id = crypto.randomUUID();
  validateContent({ text: "", edit: { id, text: "fixed" } });
  validateContent({ text: "", del: { id } });
  validateContent({ text: "", react: { id, emoji: "🔥" } });
  validateContent({ text: "", poll: { q: "Lunch?", opts: ["Yes", "No"], multi: false } });
  validateContent({ text: "hi", reply: { id, from: "a".repeat(64), text: "q" }, ttl: 30 });
  assert.throws(() => validateContent({ text: "" }));
  assert.throws(() => validateContent({ text: "", edit: { id, text: " " } }));
  assert.throws(() => validateContent({ text: "", poll: { q: "x", opts: ["one"], multi: false } }));
  assert.throws(() => validateContent({ text: "x", ttl: 1 }));
  assert.throws(() => validateContent({ text: "", vote: { id, opts: [12] } }));
});

test("fold applies edits, deletes, reactions, votes and pins with author checks", async () => {
  const msgs: { envelope: Envelope; content: Content }[] = [];
  const add = async (from: Identity, to: Identity, content: Content, time?: number) => {
    const envelope = await encryptMessage(from, to.card, content, time);
    msgs.push({ envelope, content });
    return envelope.id;
  };
  const t = Date.now();
  const m1 = await add(a, b, { text: "hello" }, t);
  const m2 = await add(b, a, { text: "Lunch?", poll: { q: "Lunch?", opts: ["Yes", "No"], multi: false } }, t + 1);
  const m3 = await add(a, b, { text: "gone soon" }, t + 2);
  await add(a, b, { text: "", edit: { id: m1, text: "hello there" } }, t + 3);
  await add(b, a, { text: "", edit: { id: m1, text: "hijack" } }, t + 4); // not the author
  await add(b, a, { text: "", del: { id: m3 } }, t + 5); // not the author: ignored
  await add(a, b, { text: "", react: { id: m1, emoji: "🔥" } }, t + 6);
  await add(b, a, { text: "", react: { id: m1, emoji: "🔥" } }, t + 7);
  await add(a, b, { text: "", vote: { id: m2, opts: [0, 1] } }, t + 8); // single-choice: first only
  await add(b, a, { text: "", pin: { id: m2, on: true } }, t + 9);
  let f = fold(msgs, a.card.id, t + 10);
  const v1 = f.byId.get(m1)!;
  assert.equal(v1.text, "hello there");
  assert.equal(v1.edited, true);
  assert.deepEqual(v1.reactions, [{ emoji: "🔥", count: 2, mine: true }]);
  assert.deepEqual(f.byId.get(m2)!.poll, { counts: [1, 0], mine: [0], voters: 1 });
  assert.ok(f.byId.has(m3));
  assert.deepEqual(f.pinned.map((p) => p.id), [m2]);
  await add(a, b, { text: "", del: { id: m3 } }, t + 11);
  await add(a, b, { text: "", react: { id: m1, emoji: "" } }, t + 12);
  const m4 = await add(a, b, { text: "poof", ttl: 5 }, t + 13);
  f = fold(msgs, a.card.id, t + 14);
  assert.equal(f.byId.has(m3), false);
  assert.deepEqual(f.byId.get(m1)!.reactions, [{ emoji: "🔥", count: 1, mine: false }]);
  assert.ok(f.byId.has(m4));
  f = fold(msgs, a.card.id, t + 13 + 5001);
  assert.equal(f.byId.has(m4), false);
});

test("unsend deletes only your own stored message", async () => {
  const e1 = await encryptMessage(a, b.card, { text: "oops" });
  assert.equal((await post(a, "send", { envelope: e1 })).status, 200);
  assert.ok((await inbox(b)).messages.some((m) => m.envelope.id === e1.id));
  const stolen = await post(b, "unsend", { id: e1.id });
  assert.equal(stolen.body.removed, 0);
  assert.ok((await inbox(b)).messages.some((m) => m.envelope.id === e1.id));
  const own = await post(a, "unsend", { id: e1.id });
  assert.equal(own.body.removed, 1);
  assert.equal((await inbox(b)).messages.some((m) => m.envelope.id === e1.id), false);
});

test("disappearing messages are deleted by the relay at expiry", async () => {
  const e = await encryptMessage(a, b.card, { text: "secret", ttl: 5 });
  const bad = await post(a, "send", { envelope: e, expires: Date.now() + 40 * 86400000 });
  assert.equal(bad.status, 400);
  assert.equal((await post(a, "send", { envelope: e, expires: Date.now() + 1500 })).status, 200);
  assert.ok((await inbox(b)).messages.some((m) => m.envelope.id === e.id));
  await sleep(7000);
  assert.equal((await inbox(b)).messages.some((m) => m.envelope.id === e.id), false);
});

test("scheduled messages are held, listed, cancellable and delivered on time", async () => {
  const at = Date.now() + 16000;
  const e = await encryptMessage(a, b.card, { text: "later" }, at);
  const early = await encryptMessage(a, b.card, { text: "too soon" }, Date.now() + 2000);
  assert.equal((await post(a, "schedule", { envelope: early, at: early.time })).status, 400);
  // c accepts messages from contacts only, and a is not one of them.
  assert.equal((await post(c, "dm-privacy", { closed: true })).status, 200);
  const toStranger = await encryptMessage(a, c.card, { text: "spam" }, at);
  assert.equal((await post(a, "schedule", { envelope: toStranger, at })).status, 403);
  await post(c, "dm-privacy", { closed: false });
  assert.equal((await post(a, "schedule", { envelope: e, at })).status, 200);
  const cancel = await encryptMessage(a, b.card, { text: "never" }, at);
  assert.equal((await post(a, "schedule", { envelope: cancel, at })).status, 200);
  const list = await post(a, "scheduled", {});
  assert.equal(list.body.items.length, 2);
  const mine = await decryptMessage(a, a.card, list.body.items.find((x: any) => x.id === e.id).envelope);
  assert.equal(mine.text, "later");
  assert.equal((await post(b, "scheduled", {})).body.items.length, 0);
  await post(b, "schedule-cancel", { id: cancel.id }); // not the sender: no effect
  assert.equal((await post(a, "scheduled", {})).body.items.length, 2);
  await post(a, "schedule-cancel", { id: cancel.id });
  assert.equal((await post(a, "scheduled", {})).body.items.length, 1);
  assert.equal((await inbox(b)).messages.some((m) => m.envelope.id === e.id), false);
  await sleep(Math.max(0, at - Date.now()) + 6500);
  const got = (await inbox(b)).messages;
  assert.ok(got.some((m) => m.envelope.id === e.id));
  assert.equal(got.some((m) => m.envelope.id === cancel.id), false);
  assert.equal((await post(a, "scheduled", {})).body.items.length, 0);
});

test("typing reaches only people who may message you", async () => {
  assert.equal((await post(a, "typing", { to: b.card.id })).status, 200);
  assert.deepEqual((await inbox(b)).typing, [a.card.id]);
  assert.deepEqual((await inbox(a)).typing, []);
  await post(b, "dm-privacy", { closed: true });
  await post(c, "typing", { to: b.card.id }); // b never added c and is contacts-only
  assert.deepEqual((await inbox(b)).typing, [a.card.id]);
  await post(b, "dm-privacy", { closed: false });
});

test("presence is shared with contacts and hidden reciprocally", async () => {
  await inbox(b);
  let r = await post(a, "presence", { ids: [b.card.id, c.card.id] });
  assert.equal(r.body.presence[b.card.id].online, true);
  assert.equal(r.body.presence[c.card.id], undefined); // c never added a
  assert.equal((await post(b, "presence-privacy", { hide: true })).status, 200);
  r = await post(a, "presence", { ids: [b.card.id] });
  assert.deepEqual(r.body.presence[b.card.id], { seen: null, online: false });
  r = await post(b, "presence", { ids: [a.card.id] });
  assert.equal(r.body.hidden, true);
  assert.deepEqual(r.body.presence[a.card.id], { seen: null, online: false });
  await post(b, "presence-privacy", { hide: false });
  r = await post(a, "presence", { ids: [b.card.id] });
  assert.equal(r.body.presence[b.card.id].online, true);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  assert.ok((db.prepare("SELECT count(*) AS n FROM scheduled").get() as { n: number }).n >= 0);
  db.close();
});
