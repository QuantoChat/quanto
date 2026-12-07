import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import {
  createIdentity,
  encryptMessage,
  decryptMessage,
  request,
  sign,
  type Identity,
  type Envelope,
} from "../src/crypto.ts";
import {
  createGroup,
  groupCards,
  groupDigest,
  parseSignal,
  memberStateBody,
  batchBody,
  groupCommit,
  type Group,
} from "../src/social.ts";
const dir = mkdtempSync(join(tmpdir(), "quanto-social-")),
  dbPath = join(dir, "relay.sqlite"),
  initialOrigin = "";
let origin = initialOrigin;
let proc: ReturnType<typeof spawn>;
// Test helper: members sign their own joins/leaves, senders sign a batch commitment.
// Integrity of commitment contents is covered separately in tests/fixes.test.ts.
function withProofs(i: Identity, action: string, data: any) {
  if ((action === "group-join" || action === "group-leave") && data && !("proof" in data))
    return {
      ...data,
      proof: sign(
        i,
        memberStateBody(data.room, i.card.id, action === "group-join" ? "active" : "left"),
      ),
    };
  if (action === "group-send" && data && !("commit" in data)) {
    const commit = groupCommit({ test: data.batch });
    return { ...data, commit, commitProof: sign(i, batchBody(data.room, data.batch, commit)) };
  }
  return data;
}
async function post(i: Identity, action: string, data: unknown) {
  data = withProofs(i, action, data);
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request(i, action, data)),
  });
  return { status: r.status, body: await r.json() };
}
async function start() {
  origin = "";
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      QUANTO_NEW_IDS_PER_IP_HOUR: "100000", QUANTO_DB: dbPath,
      QUANTO_TURN_SECRET: "test-only-secret",
      QUANTO_TURN_HOST: "turn.example.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (x) => {
    const match = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (match) origin = match[0];
  });
  let errors = "";
  proc.stderr!.on("data", (x) => (errors += x));
  for (let n = 0; n < 100; n++) {
    try {
      if ((await fetch(origin + "/api/ready")).ok) return;
    } catch {}
    if (proc.exitCode !== null) throw Error(errors);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error(errors || "Relay did not start");
}
async function stop() {
  if (proc && proc.exitCode === null)
    await new Promise<void>((r) => {
      proc.once("exit", () => r());
      proc.kill("SIGTERM");
    });
}
test("group and call signalling security integration", async (t) => {
  try {
    await start();
    const a = createIdentity("Group Alice"),
      b = createIdentity("Group Bob"),
      c = createIdentity("Group Carol"),
      e = createIdentity("Outsider");
    for (const i of [a, b, c, e])
      assert.equal((await post(i, "register", { card: i.card })).status, 200);
    for (const i of [a, b, c])
      assert.equal(
        (await post(i, "allow", { senders: [a, b, c].map((x) => x.card.id) }))
          .status,
        200,
      );
    const manifest = createGroup(a, "Study group", [b.card.id, c.card.id]);
    await t.test(
      "signed invitations are idempotent and hidden from outsiders",
      async () => {
        assert.equal((await post(a, "group-create", manifest)).status, 200);
        assert.equal((await post(a, "group-create", manifest)).status, 200);
        assert.equal((await post(e, "groups", {})).body.rooms.length, 0);
        assert.equal(
          (await post(e, "group-join", { room: manifest.id })).status,
          403,
        );
        assert.equal(
          (await post(b, "group-sync", { room: manifest.id, after: 0 })).status,
          403,
        );
        assert.equal(
          (
            await post(a, "group-create", {
              ...manifest,
              id: crypto.randomUUID(),
              name: "Forged",
            })
          ).status,
          400,
        );
      },
    );
    const g = (await post(b, "groups", {})).body.rooms[0] as Group;
    const contacts = [a, b, c].map((i) => ({ card: i.card, verified: true }));
    await t.test(
      "clients reject renamed groups, altered roster and unknown members",
      () => {
        assert.equal(groupCards(g, b, contacts).length, 3);
        assert.throws(() =>
          groupCards({ ...g, name: "Attacker rename" }, b, contacts),
        );
        assert.throws(() =>
          groupCards(
            {
              ...g,
              members: [...g.members, { id: e.card.id, state: "active" }],
            },
            b,
            [...contacts, { card: e.card, verified: true }],
          ),
        );
        // Trust on first use: unverified contacts are accepted (their id binds their keys),
        // but a member whose card the client does not have is still rejected.
        assert.equal(
          groupCards(
            g,
            b,
            contacts.map((x) => ({ ...x, verified: false })),
          ).length,
          3,
        );
        assert.throws(() =>
          groupCards(
            g,
            b,
            contacts.filter((x) => x.card.id !== c.card.id),
          ),
        );
      },
    );
    const batch = crypto.randomUUID(),
      secret = "encrypted group text " + crypto.randomUUID();
    let envelopes: Envelope[];
    await t.test(
      "only joined members receive encrypted copies; fanout is atomic",
      async () => {
        assert.equal((await post(b, "group-join", { room: g.id })).status, 200);
        envelopes = await Promise.all(
          [a, b].map((i) =>
            encryptMessage(a, i.card, {
              text: secret,
              group: { id: g.id, digest: groupDigest(g), batch },
            }),
          ),
        );
        assert.equal(
          (
            await post(a, "group-send", {
              room: g.id,
              batch,
              envelopes: [envelopes[0]],
            })
          ).status,
          400,
        );
        assert.equal(
          (await post(b, "group-sync", { room: g.id, after: 0 })).body.messages
            .length,
          0,
        );
        assert.equal(
          (await post(a, "group-send", { room: g.id, batch, envelopes }))
            .status,
          200,
        );
        assert.equal(
          (await post(a, "group-send", { room: g.id, batch, envelopes }))
            .status,
          200,
        );
        const inbox = await post(b, "group-sync", { room: g.id, after: 0 });
        assert.equal(inbox.body.messages.length, 1);
        const content = await decryptMessage(
          b,
          a.card,
          inbox.body.messages[0].envelope,
        );
        assert.equal(content.text, secret);
        assert.equal(content.group?.digest, groupDigest(g));
        assert.equal((await post(c, "group-join", { room: g.id })).status, 200);
        assert.equal(
          (await post(c, "group-sync", { room: g.id, after: 0 })).body.messages
            .length,
          0,
        );
      },
    );
    await t.test(
      "membership change requires fresh exact fanout and leaving revokes access",
      async () => {
        assert.equal(
          (
            await post(a, "group-send", {
              room: g.id,
              batch: crypto.randomUUID(),
              envelopes,
            })
          ).status,
          400,
        );
        assert.equal(
          (await post(c, "group-leave", { room: g.id })).status,
          200,
        );
        assert.equal((await post(c, "group-join", { room: g.id })).status, 403);
        assert.equal(
          (await post(c, "group-sync", { room: g.id, after: 0 })).status,
          403,
        );
      },
    );
    await t.test(
      "blocks stop group messages as well as call signalling",
      async () => {
        assert.equal(
          (await post(b, "block", { sender: a.card.id, blocked: true })).status,
          200,
        );
        assert.equal(
          (
            await post(a, "group-send", {
              room: g.id,
              batch: crypto.randomUUID(),
              envelopes,
            })
          ).status,
          403,
        );
        const envelope = await encryptMessage(a, b.card, { text: "signal" });
        assert.equal((await post(a, "signal", { envelope })).status, 403);
        assert.equal(
          (await post(b, "block", { sender: a.card.id, blocked: false }))
            .status,
          200,
        );
      },
    );
    const call = crypto.randomUUID();
    await t.test(
      "call offers and answers are encrypted, isolated and deduplicated",
      async () => {
        const offer = {
          protocol: "quanto.call.v1",
          call,
          type: "offer",
          video: false,
          sdp: "v=0\r\na=fingerprint:sha-256 TEST",
          time: Date.now(),
        };
        const envelope = await encryptMessage(a, b.card, {
          text: JSON.stringify(offer),
        });
        assert.equal((await post(a, "signal", { envelope })).status, 200);
        assert.equal((await post(a, "signal", { envelope })).status, 200);
        const inbox = await post(b, "signals", { after: 0 });
        assert.equal(inbox.body.messages.length, 1);
        assert.equal(
          parseSignal(
            (await decryptMessage(b, a.card, inbox.body.messages[0].envelope))
              .text,
          ).call,
          call,
        );
        assert.equal(
          (await post(c, "signals", { after: 0 })).body.messages.length,
          0,
        );
        await post(b, "dm-privacy", { closed: true });
        assert.equal(
          (
            await post(e, "signal", {
              envelope: await encryptMessage(e, b.card, { text: "spam" }),
            })
          ).status,
          403,
        );
        await post(b, "dm-privacy", { closed: false });
        const answer = await encryptMessage(b, a.card, {
          text: JSON.stringify({ ...offer, type: "answer" }),
        });
        assert.equal(
          (await post(b, "signal", { envelope: answer })).status,
          200,
        );
        assert.equal(
          (await post(a, "signals", { after: 0 })).body.messages.length,
          1,
        );
        assert.throws(() =>
          parseSignal(JSON.stringify({ ...offer, time: Date.now() - 180000 })),
        );
        const db = new DatabaseSync(dbPath);
        const encoded = JSON.stringify(
          db.prepare("SELECT envelope FROM signals").all(),
        );
        assert(!encoded.includes("fingerprint"));
        assert(!encoded.includes(a.kemSecret));
        db.prepare("UPDATE signals SET expires=0").run();
        db.close();
        assert.equal(
          (await post(b, "signals", { after: 0 })).body.messages.length,
          0,
        );
      },
    );
    await t.test(
      "TURN credentials are scoped and short-lived; permissions allow only this origin",
      async () => {
        const r = await post(a, "rtc-config", { peer: b.card.id });
        assert.equal(r.status, 200);
        assert.equal(r.body.iceTransportPolicy, "relay");
        const server = r.body.iceServers[0];
        assert.equal(server.username.split(":")[1], a.card.id);
        assert(
          Math.abs(
            Number(server.username.split(":")[0]) - Date.now() / 1000 - 3600,
          ) < 5,
        );
        assert.equal(
          server.credential,
          createHmac("sha1", "test-only-secret")
            .update(server.username)
            .digest("base64"),
        );
        const h = await fetch(origin + "/api/health");
        assert.equal(
          h.headers.get("permissions-policy"),
          "camera=(self), microphone=(self), geolocation=()",
        );
      },
    );
    await t.test(
      "groups and ciphertext survive restart without plaintext storage",
      async () => {
        await stop();
        await start();
        assert.equal((await post(b, "groups", {})).body.rooms.length, 1);
        assert.equal(
          (await post(b, "group-sync", { room: g.id, after: 0 })).body.messages
            .length,
          1,
        );
        const db = new DatabaseSync(dbPath, { readOnly: true });
        assert(
          !JSON.stringify(
            db.prepare("SELECT * FROM room_messages").all(),
          ).includes(secret),
        );
        db.close();
      },
    );
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
