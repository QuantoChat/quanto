import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createIdentity,
  request,
  encryptMessage,
  decryptMessage,
  type RequestBody,
  type Identity,
} from "../src/crypto.ts";
const dir = mkdtempSync(join(tmpdir(), "quanto-test-")),
  dbPath = join(dir, "relay.sqlite");
let proc: ReturnType<typeof spawn>;
const origin = "http://127.0.0.1:14318";
async function post(
  action: string,
  body: unknown,
  extra: Record<string, string> = {},
) {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", ...extra },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
async function start() {
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: "14318", QUANTO_NEW_IDS_PER_IP_HOUR: "100000", QUANTO_DB: dbPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stderr!.on("data", (c) => (output += c.toString()));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(origin + "/api/health")).ok) return;
    } catch {}
    if (proc.exitCode !== null) throw Error(output);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("Relay did not start: " + output);
}
async function stop() {
  if (!proc || proc.exitCode !== null) return;
  await new Promise<void>((r) => {
    proc.once("exit", () => r());
    proc.kill("SIGTERM");
  });
}
test("relay integration: authentication, encrypted transport, persistence and isolation", async (t) => {
  try {
    await start();
    const alice = createIdentity("Alice relay test"),
      bob = createIdentity("Bob relay test"),
      eve = createIdentity("Eve relay test");
    for (const i of [alice, bob, eve])
      assert.equal(
        (await post("register", request(i, "register", { card: i.card })))
          .status,
        200,
      );
    await t.test(
      "contact links require authentication and return only a signed public card",
      async () => {
        assert.equal(
          (
            await post("contact", {
              id: alice.card.id,
              action: "contact",
              data: { id: bob.card.id },
            })
          ).status,
          401,
        );
        const found = await post(
          "contact",
          request(alice, "contact", { id: bob.card.id }),
        );
        assert.equal(found.status, 200);
        assert.deepEqual(found.body, { card: bob.card });
        assert.equal(
          (await post("contact", request(alice, "contact", { id: "%" })))
            .status,
          400,
        );
        assert.equal(
          (
            await post(
              "contact",
              request(alice, "contact", { id: "0".repeat(64) }),
            )
          ).status,
          404,
        );
      },
    );
    for (const i of [alice, bob, eve])
      assert.equal(
        (
          await post(
            "allow",
            request(i, "allow", { senders: [alice.card.id, bob.card.id] }),
          )
        ).status,
        200,
      );
    await t.test(
      "unsigned and forged requests cannot read mailboxes",
      async () => {
        assert.equal(
          (await post("sync", { id: alice.card.id, data: { after: 0 } }))
            .status,
          401,
        );
        assert.equal(
          (
            await post("sync", {
              ...request(eve, "sync", { after: 0 }),
              id: alice.card.id,
            })
          ).status,
          401,
        );
      },
    );
    await t.test("request replay is rejected", async () => {
      const b = request(alice, "sync", { after: 0 });
      assert.equal((await post("sync", b)).status, 200);
      assert.equal((await post("sync", b)).status, 409);
    });
    await t.test("contacts-only users reject uninvited senders", async () => {
      await post("dm-privacy", request(bob, "dm-privacy", { closed: true }));
      const envelope = await encryptMessage(eve, bob.card, { text: "spam" });
      assert.equal(
        (await post("send", request(eve, "send", { envelope }))).status,
        403,
      );
      await post("dm-privacy", request(bob, "dm-privacy", { closed: false }));
    });
    const replayAcrossRestart = request(alice, "sync", { after: 0 });
    assert.equal((await post("sync", replayAcrossRestart)).status, 200);
    const secret = "Secret integration text " + crypto.randomUUID();
    const envelope = await encryptMessage(alice, bob.card, { text: secret });
    await t.test(
      "two identities exchange a real encrypted message",
      async () => {
        assert.equal(
          (await post("send", request(alice, "send", { envelope }))).status,
          200,
        );
        const r = await post("sync", request(bob, "sync", { after: 0 }));
        assert.equal(r.status, 200);
        assert.equal(r.body.messages.length, 1);
        assert.equal(
          (await decryptMessage(bob, alice.card, r.body.messages[0].envelope))
            .text,
          secret,
        );
        const reply = await encryptMessage(bob, alice.card, {
          text: "Reply encrypted too",
        });
        assert.equal(
          (await post("send", request(bob, "send", { envelope: reply })))
            .status,
          200,
        );
        const back = await post("sync", request(alice, "sync", { after: 0 }));
        assert.equal(back.body.messages.length, 2);
        assert.equal(
          (
            await decryptMessage(
              alice,
              bob.card,
              back.body.messages[1].envelope,
            )
          ).text,
          "Reply encrypted too",
        );
      },
    );
    await t.test(
      "retrying the same encrypted envelope does not duplicate it",
      async () => {
        assert.equal(
          (await post("send", request(alice, "send", { envelope }))).status,
          200,
        );
        assert.equal(
          (await post("sync", request(bob, "sync", { after: 0 }))).body.messages
            .length,
          2,
        );
      },
    );
    await t.test(
      "unrelated identity has no access to conversation",
      async () => {
        assert.equal(
          (await post("sync", request(eve, "sync", { after: 0 }))).body.messages
            .length,
          0,
        );
      },
    );
    await t.test("tampered envelope is rejected before storage", async () => {
      const changed = { ...envelope, to: eve.card.id };
      assert.equal(
        (await post("send", request(alice, "send", { envelope: changed })))
          .status,
        400,
      );
    });
    await t.test("cross-origin submission is rejected", async () => {
      assert.equal(
        (
          await post("sync", request(alice, "sync", { after: 0 }), {
            origin: "https://untrusted.example",
          })
        ).status,
        403,
      );
    });
    await t.test("ciphertext survives server restart", async () => {
      await stop();
      await start();
      assert.equal((await post("sync", replayAcrossRestart)).status, 409);
      const r = await post("sync", request(bob, "sync", { after: 0 }));
      assert.equal(r.body.messages.length, 2);
      assert.equal(
        (await decryptMessage(bob, alice.card, r.body.messages[0].envelope))
          .text,
        secret,
      );
    });
    await t.test(
      "SQLite stores neither private keys nor message plaintext",
      () => {
        const db = new DatabaseSync(dbPath, { readOnly: true });
        const all = JSON.stringify({
          accounts: db.prepare("SELECT * FROM accounts").all(),
          messages: db.prepare("SELECT * FROM messages").all(),
        });
        db.close();
        assert(!all.includes(secret));
        assert(!all.includes(alice.kemSecret));
        assert(!all.includes(bob.signSecret));
      },
    );
    await t.test(
      "revoked contact permission prevents further messages",
      async () => {
        await post("dm-privacy", request(bob, "dm-privacy", { closed: true }));
        assert.equal(
          (await post("allow", request(bob, "allow", { senders: [] }))).status,
          200,
        );
        const next = await encryptMessage(alice, bob.card, {
          text: "Must not arrive",
        });
        assert.equal(
          (await post("send", request(alice, "send", { envelope: next })))
            .status,
          403,
        );
      },
    );
    await t.test(
      "authenticated limits isolate users, resist header spoofing, and survive restart",
      async () => {
        let limited = false;
        for (let n = 0; n < 181; n++) {
          const r = await post("sync", request(eve, "sync", { after: 0 }), {
            "x-forwarded-for": "192.0.2." + (n % 250),
          });
          if (r.status === 429) {
            limited = true;
            break;
          }
          assert.equal(r.status, 200);
        }
        assert(limited);
        assert.equal(
          (await post("sync", request(bob, "sync", { after: 0 }))).status,
          200,
        );
        await stop();
        await start();
        assert.equal(
          (await post("sync", request(eve, "sync", { after: 0 }))).status,
          429,
        );
        assert.equal((await fetch(origin + "/api/ready")).status, 200);
      },
    );
    await t.test(
      "blocks survive permission refresh and restart; explicit unblock restores delivery",
      async () => {
        assert.equal(
          (
            await post(
              "block",
              request(bob, "block", { sender: alice.card.id, blocked: true }),
            )
          ).status,
          200,
        );
        assert.equal(
          (
            await post(
              "allow",
              request(bob, "allow", { senders: [alice.card.id] }),
            )
          ).status,
          200,
        );
        await stop();
        await start();
        const next = await encryptMessage(alice, bob.card, {
          text: "Block check",
        });
        assert.equal(
          (await post("send", request(alice, "send", { envelope: next })))
            .status,
          403,
        );
        const reverse = await encryptMessage(bob, alice.card, {
          text: "Reverse block check",
        });
        assert.equal(
          (await post("send", request(bob, "send", { envelope: reverse })))
            .status,
          403,
        );
        assert.equal(
          (
            await post(
              "block",
              request(bob, "block", { sender: alice.card.id, blocked: false }),
            )
          ).status,
          200,
        );
        assert.equal(
          (await post("send", request(alice, "send", { envelope: next })))
            .status,
          200,
        );
      },
    );
    await t.test("security headers and no-store are set", async () => {
      const r = await fetch(origin + "/api/health");
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.equal(r.headers.get("x-frame-options"), "DENY");
      assert(
        r.headers
          .get("content-security-policy")
          ?.includes("frame-ancestors 'none'"),
      );
    });
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
