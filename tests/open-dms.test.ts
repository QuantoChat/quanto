import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIdentity, encryptMessage, request, type Identity } from "../src/crypto.ts";

const dir = mkdtempSync(join(tmpdir(), "quanto-open-")),
  dbPath = join(dir, "relay.sqlite");
let origin = "";
let proc: ReturnType<typeof spawn>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function post(i: Identity, action: string, data: unknown) {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request(i, action, data)),
  });
  return { status: r.status, body: await r.json() };
}
const send = async (from: Identity, to: Identity, text = "hi") =>
  (await post(from, "send", { envelope: await encryptMessage(from, to.card, { text }) })).status;
let a: Identity, b: Identity, c: Identity, d: Identity, e: Identity, f: Identity;
test.before(async () => {
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: "0", QUANTO_NEW_IDS_PER_IP_HOUR: "100000", QUANTO_NEW_CHATS_PER_DAY: "2", QUANTO_DB: dbPath },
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
  [a, b, c, d, e, f] = ["Ada", "Bo", "Cy", "Di", "Ed", "Fi"].map((n) => createIdentity(n));
  for (const i of [a, b, c, d, e, f]) assert.equal((await post(i, "register", { card: i.card })).status, 200);
  assert.equal((await post(a, "allow", { senders: [b.card.id] })).status, 200);
});
test.after(() => {
  proc.kill();
  rmSync(dir, { recursive: true, force: true });
});

test("anyone can message by default; the reply needs no add-back", async () => {
  assert.equal((await post(a, "dm-privacy", {})).body.closed, false);
  assert.equal(await send(c, a, "hello stranger"), 200);
  assert.equal(await send(a, c, "hi back"), 200);
  const inbox = (await post(a, "sync", { after: 0 })).body.messages as { envelope: { from: string } }[];
  assert.ok(inbox.some((m) => m.envelope.from === c.card.id));
});

test("only-my-contacts blocks strangers but not contacts, and can be reopened", async () => {
  assert.equal((await post(a, "dm-privacy", { closed: true })).body.closed, true);
  assert.equal(await send(d, a), 403);
  assert.equal(await send(b, a), 200);
  assert.equal((await post(a, "typing", { to: a.card.id })).status, 200);
  assert.equal((await post(a, "dm-privacy", { closed: "yes" })).status, 400);
  assert.equal((await post(a, "dm-privacy", { closed: false })).body.closed, false);
  assert.equal(await send(d, a), 200);
});

test("blocking still stops a stranger", async () => {
  assert.equal((await post(a, "block", { sender: e.card.id, blocked: true })).status, 200);
  assert.equal(await send(e, a), 403);
});

test("strangers can only start a few new chats a day; existing chats keep working", async () => {
  assert.equal(await send(f, a), 200);
  assert.equal(await send(f, b), 200);
  assert.equal(await send(f, c), 429);
  assert.equal(await send(f, a, "again"), 200);
});

test("group invites follow the same rule", async () => {
  const room = crypto.randomUUID();
  const r = await post(d, "group-create", { id: room, name: "Open", members: [d.card.id, c.card.id] });
  assert.notEqual(r.status, 403, JSON.stringify(r.body));
});

test("long-poll sync returns as soon as a message arrives", async () => {
  const cursor = Math.max(0, ...((await post(b, "sync", { after: 0 })).body.messages as { seq: number }[]).map((m) => m.seq));
  const t0 = Date.now();
  const waiting = post(b, "sync", { after: cursor, wait: 20000 });
  await sleep(300);
  assert.equal(await send(c, b, "wake up"), 200);
  const r = await waiting;
  assert.ok(Date.now() - t0 < 3000, "returned in " + (Date.now() - t0) + " ms");
  assert.equal(r.body.messages.length, 1);
});

test("long-poll sync with nothing new returns after the wait, empty", async () => {
  const cursor = Math.max(0, ...((await post(c, "sync", { after: 0 })).body.messages as { seq: number }[]).map((m) => m.seq));
  const t0 = Date.now();
  const r = await post(c, "sync", { after: cursor, wait: 1200 });
  const took = Date.now() - t0;
  assert.ok(took >= 1100 && took < 4000, "took " + took);
  assert.equal(r.body.messages.length, 0);
  assert.ok(Array.isArray(r.body.rooms));
});

test("calls follow the same rule as messages", async () => {
  // Nobody configured TURN in tests, so an allowed request reaches the provider step (503).
  assert.equal((await post(d, "rtc-config", { peer: c.card.id })).status, 503);
  await post(c, "dm-privacy", { closed: true });
  assert.equal((await post(d, "rtc-config", { peer: c.card.id })).status, 403);
  await post(c, "dm-privacy", { closed: false });
});
